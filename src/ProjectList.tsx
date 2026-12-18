import { useState } from 'react'
import { Box, Check, Ellipsis, MessageCircle, Pencil, RotateCcw, Trash2 } from 'lucide-react'

export type Library = {
  version: number
  projects: Record<string, { name?: string; trash?: string; removed?: boolean; deleting?: boolean }>
}

type Project = { id: string; name: string; kind: string; draft?: boolean }
type Action = 'rename' | 'trash' | 'restore' | 'purge'
type Props = {
  projects: Project[]
  library: Library
  selected: string | null
  running: string[]
  open: (id: string, draft: boolean) => void
  changed: (next: Library) => void
}

export function ProjectList({ projects, library, selected, running, open, changed }: Props) {
  const [editing, setEditing] = useState('')
  const [step, setStep] = useState<'actions' | 'rename' | 'trash' | 'purge'>('actions')
  const [trashToken, setTrashToken] = useState<string>()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const trash = Object.entries(library.projects).filter(([, entry]) => entry.trash)

  function toggle(id: string) {
    setEditing(editing === id ? '' : id)
    setTrashToken(library.projects[id]?.trash)
    setStep('actions')
    setError('')
  }

  async function change(project: Project, action: Action) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const response = await fetch('/api/projects', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, id: project.id, token: trashToken,
          name: action === 'rename' ? name.trim() : project.name.slice(0, 200) }),
        signal: AbortSignal.timeout(20000),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      changed(data)
      setEditing('')
    } catch (cause) {
      setError(cause instanceof Error && !(cause instanceof SyntaxError) ? cause.message : 'Could not update the project. Try again.')
    } finally { setBusy(false) }
  }

  function row(project: Project) {
    const { id, kind, draft } = project
    const entry = library.projects[id]
    const title = entry?.name ?? project.name
    const deleted = !!entry?.trash
    const working = running.includes(id)
    const expanded = editing === id && trashToken === entry?.trash
    const Icon = deleted ? Trash2 : draft ? MessageCircle : Box
    const label = <><Icon size={20}/><span>{title}<small>{working ? 'Codex is working' : kind}</small></span></>
    return <div key={id}>
      <div className="project-row">
        {deleted ? <div className="project-label">{label}</div> :
          <button className="project-label" onClick={() => open(id, !!draft)}>
            {label}{selected === id && <Check size={18}/>}
          </button>}
        <button className="project-more" disabled={busy} aria-label={`Manage ${title}`}
          aria-expanded={expanded} onClick={() => toggle(id)}><Ellipsis size={22}/></button>
      </div>
      {expanded && <div className="project-edit">
        {step === 'actions' ? <>
          <div className="project-buttons">
            {deleted ? <button disabled={busy || entry.deleting} onClick={() => void change(project, 'restore')}><RotateCcw size={16}/>Restore</button>
              : <button disabled={busy} onClick={() => { setName(title); setStep('rename') }}><Pencil size={16}/>Rename</button>}
            <button disabled={busy || working} className="destructive" onClick={() => setStep(deleted ? 'purge' : 'trash')}>
              <Trash2 size={16}/>{deleted ? 'Delete forever' : 'Delete'}
            </button>
          </div>
          {working && <p>Stop Codex on this project before deleting it.</p>}
        </> : <form onSubmit={event => { event.preventDefault(); void change(project, step) }}>
          {step === 'rename' ? <input autoFocus aria-label="Project name" maxLength={200} required
            onFocus={event => event.target.select()} value={name} onChange={event => setName(event.target.value)}/>
            : <p>{step === 'purge' ? 'Permanently delete this project, its model files, imports, workbench chat and photos? This cannot be undone.'
              : 'Move this project and chat to Trash on all devices? You can restore them later.'}</p>}
          <div className="project-buttons">
            <button type="button" disabled={busy} onClick={() => toggle(id)}>Cancel</button>
            <button type="submit" className={step === 'rename' ? 'save-name' : 'destructive'}
              disabled={busy || (step === 'rename' ? !name.trim() : working)}>
              {step === 'rename' ? 'Save' : step === 'trash' ? 'Move to Trash' : 'Delete forever'}
            </button>
          </div>
        </form>}
        {error && <p role="alert">{error}</p>}
      </div>}
    </div>
  }

  return <>
    <div className="rows">{projects.map(row)}</div>
    {!!trash.length && <details className="project-trash">
      <summary>Trash ({trash.length})</summary>
      <div className="rows">{trash.map(([id, entry]) => row({ id, name: entry.name ?? id, kind: entry.deleting ? 'Deletion incomplete' : 'In Trash' }))}</div>
    </details>}
  </>
}
