import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { removePhotos } from './chat-photos.mjs'

// Codex names a new draft with name_project("...") as its whole cad_python call.
export function parseProjectName(code) {
  const call = /^\s*name_project\(\s*("(?:[^"\\\r\n]|\\.)*")\s*\)\s*$/.exec(code)
  let name = ''
  try { name = call ? JSON.parse(call[1]).trim() : '' } catch { /* Reported below. */ }
  if (!name || name.length > 60 || /[\p{Cc}]/u.test(name)) throw new Error('Use name_project("Name") with a name of up to 60 characters on one line.')
  return name
}

// A project's ID is also its source path, import key and conversation key.
// Keep user-facing titles and Trash independent of regenerated CAD metadata.
export function projectLibrary(workspace, directory) {
  const folder = path.join(directory, 'library')
  const file = path.join(folder, 'projects.json')
  let current
  let writes = Promise.resolve()

  async function read() {
    current ??= readFile(file, 'utf8').then(JSON.parse).catch(error => {
      if (error.code === 'ENOENT') return { version: 0, projects: {} }
      current = undefined
      throw error
    })
    return current
  }

  async function save(library, id, entry) {
    const next = { version: library.version + 1, projects: { ...library.projects, [id]: entry } }
    await mkdir(folder, { recursive: true, mode: 0o700 })
    await writeFile(file + '.tmp', JSON.stringify(next), { mode: 0o600 })
    await rename(file + '.tmp', file)
    current = next
    return next
  }

  async function apply({ id, action, name, token }, chat) {
    const library = await read()
    const previous = library.projects[id]
    if (previous?.removed) throw new Error('This project has already been deleted.')
    if (action === 'restore' || action === 'purge') {
      if (!previous?.trash || token !== previous.trash) throw new Error('Trash changed. Reopen Models and try again.')
      if (action === 'restore') {
        if (previous.deleting) throw new Error('Deletion has started. Finish deleting this project.')
        return save(library, id, { name: previous.name })
      }
      // A partial filesystem failure must stay retryable, never restore half a model.
      const deleting = await save(library, id, { ...previous, deleting: true })
      await rm(path.join(workspace, 'public', 'generated', 'models', id), { recursive: true, force: true })
      await rm(path.join(workspace, 'versions', id), { recursive: true, force: true })
      for (const suffix of ['.step', '.stl']) await rm(path.join(workspace, 'imports', id + suffix), { force: true })
      for (const suffix of ['.py', '.appearance.json']) await rm(path.join(workspace, 'models', id + suffix), { force: true })
      await removePhotos(directory, chat.messages)
      await rm(path.join(directory, id + '.json'), { force: true })
      // Older tabs can still have this draft ID in browser storage.
      return save(deleting, id, { removed: true })
    }
    if (previous?.trash) throw new Error('Restore this project from Trash first.')
    if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\r\n]/.test(name)) {
      throw new Error('Enter a project name of up to 200 characters.')
    }
    if (action === 'rename') return save(library, id, { name: name.trim() })
    if (action === 'trash') return save(library, id, { name: previous?.name || name.trim(), trash: randomUUID() })
    throw new Error('Unknown project action.')
  }

  function change(data, chat) {
    const result = writes.then(() => apply(data, chat))
    writes = result.catch(() => {})
    return result
  }

  return { read, change }
}
