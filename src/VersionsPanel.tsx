import { useEffect, useState } from 'react'
import { Box, Check, RotateCcw } from 'lucide-react'

type Version = { id: string; savedAt: number; thumbnail: boolean; current: boolean }
type Props = { model: string; revision: string; working: boolean; restored: () => void }

const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })

export function VersionsPanel({ model, revision, working, restored }: Props) {
  const [versions, setVersions] = useState<Version[]>()
  const [chosen, setChosen] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const url = `/api/models/${model}/versions`

  useEffect(() => {
    const controller = new AbortController()
    fetch(url, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      setVersions(data.versions)
    }).catch(() => {
      if (!controller.signal.aborted) setError('Could not load versions. Close and try again.')
    })
    return () => controller.abort()
    // A render or a Codex turn while the sheet is open can change the list.
  }, [url, revision, working])

  async function restore(version: string) {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version }), signal: AbortSignal.timeout(310000),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error)
      restored()
    } catch (cause) {
      setError(cause instanceof Error && cause.name === 'Error'
        ? cause.message : 'Could not confirm the restore. Reopen Versions to check.')
    } finally { setBusy(false) }
  }

  if (!versions) return error ? <p className="chat-error" role="alert">{error}</p> : <p className="help" role="status">Loading versions…</p>
  if (!versions.length) return <p className="help">No versions yet. One is saved each time this model renders and before each Codex request.</p>
  return <>
    {working && <p className="help">Stop Codex on this model before restoring a version.</p>}
    <div className="rows versions">
      {versions.map(version => {
        const date = new Date(version.savedAt)
        const label = `${day.format(date)}, ${time.format(date)}`
        const preview = version.thumbnail ? <img src={`${url}/${version.id}.png`} alt="" loading="lazy"/> : <Box size={26} strokeWidth={1.4}/>
        const text = <span>{label}<small>{version.current ? 'Current version' : version.thumbnail ? 'Rendered' : 'Saved before an edit'}</small></span>
        if (version.current) return <div key={version.id} className="version-row">{preview}{text}<Check size={18}/></div>
        return <div key={version.id}>
          <button className="version-row" disabled={busy || working} aria-expanded={chosen === version.id}
            onClick={() => { setChosen(chosen === version.id ? '' : version.id); setError('') }}>{preview}{text}</button>
          {chosen === version.id && <div className="project-edit">
            <p>{busy ? 'Restoring and rendering…' : 'Roll the model back to this version? The current model stays in this list.'}</p>
            <div className="project-buttons">
              <button disabled={busy} onClick={() => setChosen('')}>Cancel</button>
              <button className="save-name" disabled={busy || working} onClick={() => void restore(version.id)}><RotateCcw size={16}/>Restore</button>
            </div>
            {error && <p role="alert">{error}</p>}
          </div>}
        </div>
      })}
    </div>
    <p className="help">Restoring brings back the model source and its colours, then renders it again. The conversation stays as it is.</p>
  </>
}
