import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { forget, keep, restore, type Pending, type Submission } from './outbox'

export type Skill = { id?: string; revision?: string; text: string; enabled: boolean; model: string | null }
export type SkillProposal = { id: string; text: string; model: string | null; replaces?: { id: string; text: string } }
type Fields = Submission | { skill: Skill } | { proposal: string } | { requestId: string }
type Action = 'saveSkill' | 'deleteSkill' | 'acceptSkill' | 'dismissSkill' | 'status' | 'send' | 'retry' | 'login' | 'logout' | 'cancelLogin' | 'stop' | 'clear'
type Chat = {
  model: string
  title?: string
  codexModels: { id: string; name: string; family: string; isDefault: boolean; efforts?: string[]; defaultEffort?: string | null }[]
  account: { email: string } | null
  login?: { code: string; url: string }
  authError?: string
  runningModels?: string[]
  savedDrafts?: { id: string; title: string; replied: boolean }[]
  progress?: string
  skills: Skill[] | null
  proposals?: SkillProposal[]
  retryId?: string
  messages: { requestId?: string; selection?: string[]; photos?: string[]; used?: string[]; role: 'assistant' | 'user'; text: string }[]
  partial?: string
  error?: string
}

export function useCodex(model: string, libraryOpen: boolean) {
  // Replies can arrive out of order when switching projects during a send.
  type ProjectState = { result?: Chat; pending?: Pending; waiting?: boolean; offline?: boolean; error?: string }
  const [projects, setProjects] = useState<Record<string, ProjectState>>({})
  const { result, pending, waiting = false, offline = false, error = '' } = projects[model] ?? {}
  function update(fields: ProjectState) {
    setProjects(current => ({ ...current, [model]: { ...current[model], ...fields } }))
  }
  const [preferred, setPreferred] = useState(() => {
    try { return localStorage.getItem('form-cad-codex-family') } catch { return null }
  })
  const models = result?.codexModels ?? []
  const selectedFamily = models.some(item => item.family === preferred) ? preferred : ''
  const selectedModel = models.find(item => item.family === preferred) ?? models.find(item => item.isDefault) ?? models[0]
  function chooseModel(family: string) {
    setPreferred(family)
    try { localStorage.setItem('form-cad-codex-family', family) } catch { /* Session-only when storage is disabled. */ }
  }
  // Thinking levels differ by model, so remember one per model family.
  const [efforts, setEfforts] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('form-cad-codex-effort') || '{}') } catch { return {} }
  })
  const chosenEffort = selectedModel && efforts[selectedModel.family]
  const selectedEffort = chosenEffort && selectedModel.efforts?.includes(chosenEffort) ? chosenEffort : ''
  function chooseEffort(effort: string) {
    if (!selectedModel) return
    const next = { ...efforts, [selectedModel.family]: effort }
    if (!effort) delete next[selectedModel.family]
    setEfforts(next)
    try { localStorage.setItem('form-cad-codex-effort', JSON.stringify(next)) } catch { /* Session-only when storage is disabled. */ }
  }
  const serial = useRef(new Map<string, number>())
  const busy = useRef(new Set<string>())
  const chat = result
  function discard() {
    if (!pending || busy.current.has(model)) return
    forget(pending)
    update({ pending: undefined, error: '' })
  }
  const loaded = useRef(new Set<string>())
  async function act(action: Action, fields?: Fields) {
    if (busy.current.has(model)) return false
    const id = (serial.current.get(model) ?? 0) + 1
    serial.current.set(model, id)
    const submission = action === 'send' && fields && 'text' in fields
      // A chosen level belongs to one family, so pin that family even in Automatic mode.
      ? pending ?? { ...fields, model, codexFamily: selectedFamily || (selectedEffort && selectedModel?.family) || undefined, codexEffort: selectedEffort || undefined,
          requestId: Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('') }
      : undefined
    const backup = submission && !pending ? keep(submission).then(() => true, () => false) : undefined
    if (action !== 'status') {
      busy.current.add(model)
      if (submission) update({ pending: submission })
      update({ waiting: true, error: '' })
    }
    let rejected = false
    try {
      const body = JSON.stringify({ action, model, includeDrafts: libraryOpen, ...(submission ?? fields) })
      const response = await fetch('/api/codex', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body, signal: AbortSignal.timeout(action === 'status' ? 12000 : 65000),
        // Allow small sends to finish uploading when the app is dismissed.
        keepalive: action === 'send' && new Blob([body]).size < 60000,
      })
      const data = await response.json()
      if (id !== serial.current.get(model)) return false
      if (!response.ok || data.model !== model) {
        rejected = response.status >= 400 && response.status < 500
        throw new Error(data.error || 'Could not reach Codex.')
      }
      const state: ProjectState = { result: data, offline: false }
      if (submission) {
        void Promise.resolve(backup).then(() => forget(submission))
        state.pending = undefined
      } else if (action === 'status') {
        // A missing response does not imply a failed upload. Reconcile before offering a retry.
        const items = pending ? [pending] : loaded.current.has(model) ? [] : await restore(model)
        if (id !== serial.current.get(model)) return false
        if (items.length > 1) loaded.current.delete(model)
        else loaded.current.add(model)
        if (items.length) {
          const received = new Set((data as Chat).messages.map(item => item.requestId))
          for (const item of items) if (received.has(item.requestId)) forget(item)
          state.pending = items.find(item => !received.has(item.requestId))
          if (!state.pending) state.error = ''
        }
      }
      update(state)
      return true
    } catch (cause) {
      if (id !== serial.current.get(model)) return false
      if (submission && !pending) {
        if (!rejected) {
          update({ offline: true })
          return true // The recoverable copy now owns the draft until delivery is confirmed.
        }
        void backup?.then(() => forget(submission))
        update({ pending: undefined })
      }
      if (action === 'status' || cause instanceof TypeError || cause instanceof DOMException) update({ offline: true })
      else update({ error: cause instanceof Error ? cause.message : 'Please try again.' })
      return false
    } finally {
      if (action !== 'status') {
        busy.current.delete(model)
        update({ waiting: false })
      }
    }
  }

  const refresh = useEffectEvent(() => act('status'))
  const interval = offline ? 5000 : chat?.progress || chat?.login ? 1100 : libraryOpen || chat?.runningModels?.length ? 3000 : 15000
  useEffect(() => {
    let timer: number
    let disposed = false
    const poll = async () => {
      clearTimeout(timer)
      if (document.hidden) return
      await refresh()
      if (!disposed) timer = window.setTimeout(poll, interval)
    }
    void poll()
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('online', poll)
    window.addEventListener('pageshow', poll)
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('online', poll)
      window.removeEventListener('pageshow', poll)
    }
  }, [model, interval, libraryOpen])
  return { chat, pending, discard, waiting, error, offline, act, models, selectedModel, selectedFamily, chooseModel, selectedEffort, chooseEffort }
}
