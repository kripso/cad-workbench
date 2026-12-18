import { useState } from 'react'
import { Box, Check, ChevronRight, Plus, Printer, Ruler, Trash2 } from 'lucide-react'
import type { Skill, useCodex } from './useCodex'

const examples = [
  { icon: Printer, label: '3D printing', text: 'For 3D printed parts, prefer flat bases and shapes that print without supports.' },
  { icon: Ruler, label: 'Hardware', text: 'When designing screw mounts, use my 5 × 16 mm countersunk screws where they fit.' },
  { icon: Box, label: 'Finishing', text: 'On exposed edges, use small rounded corners. Keep mating faces flat.' },
]

type Props = { connection: ReturnType<typeof useCodex>; modelName: string; signIn: () => void }

export function SkillsPanel({ connection, modelName, signIn }: Props) {
  const { chat, waiting, error, offline, act } = connection
  const [draft, setDraft] = useState<Skill | null>(null)
  const [failure, setFailure] = useState(false)
  const [notice, setNotice] = useState('')
  const skills = chat?.skills?.filter(item => item.model === null || item.model === chat.model) ?? []
  function edit(skill: Skill | null) {
    setFailure(false)
    setNotice('')
    setDraft(skill)
  }
  async function change(skill: Skill, remove = false) {
    setFailure(false)
    const saved = await act(remove ? 'deleteSkill' : 'saveSkill', { skill })
    if (!saved) { setFailure(true); return }
    setDraft(null)
    setNotice(remove ? 'Skill deleted' : 'Saved for your next message')
  }

  if (!chat || !chat.skills) return <div className="skills-pane">
    {offline ? <button className="secondary" onClick={() => void act('status')}>Reconnect</button>
      : !chat ? <p>Loading skills…</p>
      : <><h3>Personal skills</h3><p>Sign in with ChatGPT to save design preferences across your devices.</p>
        <button className="primary" onClick={signIn}>Sign in with ChatGPT</button></>}
  </div>

  const blank = { text: '', enabled: true, model: null }
  return <div className="skills-pane">
    {draft ? <form onSubmit={event => { event.preventDefault(); void change(draft) }}>
      <label htmlFor="skill-text">{draft.id ? 'Edit skill' : 'New skill'}</label>
      <p>In one sentence, say when it matters and what you prefer.</p>
      <textarea id="skill-text" maxLength={500} rows={5} value={draft.text} placeholder={examples[0].text}
        onChange={event => setDraft({ ...draft, text: event.target.value })}/>
      <label className="skill-scope"><input type="checkbox" checked={!!draft.model}
        onChange={event => setDraft({ ...draft, model: event.target.checked ? chat.model : null })}/>
        <span>Only for this design<small>{modelName}</small></span>
      </label>
      <div className="skill-actions">
        <button type="button" className="secondary" disabled={waiting} onClick={() => edit(null)}>Cancel</button>
        <button className="primary" disabled={!draft.text.trim() || waiting || offline}><Check size={17}/>Save</button>
      </div>
      {draft.id && <button className="delete-skill" type="button" disabled={waiting || offline} onClick={() => {
        if (window.confirm('Delete this skill?')) void change(draft, true)
      }}><Trash2 size={16}/>Delete skill</button>}
    </form> : <>
      <h3>Design preferences</h3>
      <p>Codex looks up your skills when they could matter and may suggest new ones as you work. What you say in chat takes priority.</p>
      <button className="primary" onClick={() => edit(blank)}><Plus size={18}/>New skill</button>
      {skills.length ? <div className="skill-list">{skills.map(item => <div key={item.id} className="skill-row">
        <button className="skill-edit" onClick={() => edit(item)}>
          <span>{item.text}</span><small>{item.model ? 'This design' : 'All designs'}</small>
        </button>
        <button role="switch" aria-checked={item.enabled} aria-label={item.text} className="skill-toggle" disabled={offline || waiting}
          onClick={() => void change({ ...item, enabled: !item.enabled })}><span/></button>
      </div>)}</div> : null}
      <details className="skill-examples" open={!skills.length}>
        <summary>Start from an example</summary>
        {examples.map(({ icon: Icon, label, text }) => <button key={label} onClick={() => edit({ ...blank, text })}>
          <Icon size={18}/>{label}<ChevronRight size={16}/>
        </button>)}
      </details>
    </>}
    {offline ? <p role="alert">Reconnect to save changes.</p>
      : failure ? <p role="alert">{error || 'Could not save. Try again.'}</p>
      : notice && <p role="status">{notice}</p>}
  </div>
}
