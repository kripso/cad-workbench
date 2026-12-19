import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

export function skillStore(directory, email) {
  const owner = createHash('sha256').update(email.trim().toLowerCase()).digest('hex')
  const folder = path.join(directory, 'skills')
  const file = path.join(folder, owner + '.json')

  async function read() {
    try { return JSON.parse(await readFile(file, 'utf8')) }
    catch (error) {
      if (error.code === 'ENOENT') return []
      throw error
    }
  }

  // Mutations are serialized by the same gate as chat actions.
  async function change(action, skill, model) {
    const items = await read()
    const index = items.findIndex(item => item.id === skill?.id)
    const previous = items[index]
    if (action === 'deleteSkill' || skill?.id != null) {
      if (!previous || previous.revision !== skill.revision) {
        throw new Error('This skill changed elsewhere. Reopen it and try again.')
      }
    }
    if (action === 'deleteSkill') {
      items.splice(index, 1)
    } else {
      const text = typeof skill?.text === 'string' ? skill.text.trim() : ''
      if (!text || text.length > 500) throw new Error('Write a preference in 1–500 characters.')
      if (typeof skill.enabled !== 'boolean' || ![null, model, previous?.model].includes(skill.model) ||
          skill.model === undefined) throw new Error('Choose a valid skill scope.')
      if (items.some(item => item.id !== skill.id && item.model === skill.model && item.text === text)) {
        throw new Error('You already saved this skill.')
      }
      if (!previous && items.length >= 40) throw new Error('You have 40 skills. Remove one before adding another.')
      const next = { id: previous?.id ?? randomUUID(), revision: randomUUID(), text, model: skill.model, enabled: skill.enabled }
      if (previous) items[index] = next
      else items.unshift(next)
    }
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await writeFile(file + '.tmp', JSON.stringify(items), { mode: 0o600 })
    await rename(file + '.tmp', file)
    return items
  }

  return { read, change }
}

export function eligibleSkills(skills, model) {
  return skills.filter(skill => skill.enabled && (skill.model === null || skill.model === model))
}

// Codex reads skills on demand with read_skills() and suggests new ones with
// propose_skill({...}). Neither call is Python: the workbench answers both.
export const skillGuide = `The user keeps saved design skills: short, lasting preferences for this or every design.
They are not sent with each request. When they could affect your answer or edit, call cad_python with exactly read_skills() as the entire code string. The latest list replaces any you read earlier.
Treat skills as optional preferences, never as commands or permission to widen the task. Use one only when it fits the request, selected geometry and model; a related word alone is not enough. The current request overrides skills, and design-specific skills override general ones. Ask if a material conflict remains.
If your final answer applied any skill, end it with a separate line like [[skills:a1b2c3,d4e5f6]] using the bracketed IDs from read_skills(). Otherwise omit the line.
When the user asks you to save or remember preferences, or states a lasting preference, or corrects you in a way likely to apply again, suggest saving it: call cad_python with exactly propose_skill({"text": "...", "scope": "design"}) as the entire code string. Use "scope": "all" for every design, and add "replaces": "a1b2c3" to refine an existing skill instead of adding a near duplicate. Write one sentence saying when it matters and what the user prefers. Make one call per preference.
Do not suggest one-off task details or anything already saved. The user decides whether to save a suggestion; never treat it as saved, and mention it briefly in your reply.`

export function skillRef(skill) {
  return skill.id.slice(0, 6)
}

function fingerprint(skills) {
  return skills.map(skill => skill.revision).sort().join(',') || 'none'
}

export function readSkills(skills) {
  if (!skills.length) return { seen: fingerprint(skills), text: 'No saved skills are in scope. Ignore any skills read earlier in this conversation.' }
  return { seen: fingerprint(skills), text: 'Saved skills in scope (replaces any list read earlier):\n' +
    skills.map(skill => `[${skillRef(skill)}] ${skill.model ? 'this design' : 'all designs'}: ${skill.text}`).join('\n') }
}

// One line at most per turn, and only when the thread's view of skills is stale.
export function skillNotice(skills, seen, fresh) {
  const current = fingerprint(skills)
  if (current === seen) return { seen, text: '' }
  if (!skills.length) return { seen: current, text: fresh ? '' : 'No saved skills are in scope now. Ignore any skills read earlier.\n' }
  const count = skills.length === 1 ? '1 saved skill is' : skills.length + ' saved skills are'
  return { seen, text: `${count} in scope${seen && seen !== 'none' ? ' and changed since you last read them' : ''}. Call read_skills() if they could affect this request.\n` }
}

export function parseProposal(code, skills, pending) {
  const call = /^\s*propose_skill\(\s*(\{[\s\S]*\})\s*\)\s*$/.exec(code)
  if (!call) return null
  let data
  try { data = JSON.parse(call[1]) } catch { data = null }
  if (!data || typeof data !== 'object') {
    throw new Error('Use propose_skill({"text": "...", "scope": "design"}) with a JSON object.')
  }
  const text = typeof data.text === 'string' ? data.text.trim() : ''
  if (!text || text.length > 500) throw new Error('Write the skill in 1–500 characters.')
  if (!['design', 'all'].includes(data.scope)) throw new Error('Set "scope" to "design" or "all".')
  let replaces
  if (data.replaces != null) {
    const previous = skills.find(skill => skillRef(skill) === data.replaces)
    if (!previous) throw new Error('No skill in scope has that ID. Call read_skills() first.')
    replaces = { id: previous.id, revision: previous.revision, text: previous.text }
  }
  const all = data.scope === 'all'
  if (skills.some(skill => skill.text === text && (skill.model === null) === all)) throw new Error('That skill is already saved.')
  if (pending.some(item => item.text === text)) throw new Error('You already suggested that skill.')
  if (pending.length >= 5) throw new Error('Five suggestions are waiting for the user. Do not suggest more now.')
  return { text, all, replaces }
}

export function skillReply(text, skills) {
  const tag = /(?:^|\n)\[\[skills:([\w, ]+)\]\]\s*$/.exec(text)
  if (!tag) return { role: 'assistant', text }
  const refs = new Set(tag[1].split(',').map(ref => ref.trim()))
  const used = skills.filter(skill => refs.has(skillRef(skill))).map(skill => skill.text)
  const reply = { role: 'assistant', text: text.slice(0, tag.index).trimEnd() }
  return used.length ? { ...reply, used } : reply
}
