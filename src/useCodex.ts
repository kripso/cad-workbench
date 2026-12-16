import { useEffect, useEffectEvent, useRef, useState } from 'react'

export type Skill = { id?: string; revision?: string; text: string; enabled: boolean; model: string | null }
type Fields = { text: string; context: string; selection: string[]; photos: string[] } | { skill: Skill }
type Action = 'saveSkill' | 'deleteSkill' | 'status' | 'send' | 'login' | 'logout' | 'cancelLogin' | 'stop' | 'clear'
type Chat = {
  model: string
  codexModels: { id: string; name: string; family: string; isDefault: boolean }[]
  account: { email: string } | null
  login?: { code: string; url: string }
  authError?: string
  runningModels?: string[]
  progress?: string
  skills: Skill[] | null
  messages: { selection?: string[]; photos?: string[]; used?: string[]; role: 'assistant' | 'user'; text: string }[]
  partial?: string
  error?: string
}

export function useCodex(model: string, libraryOpen: boolean) {
  // Replies can arrive out of order when switching projects during a send.
  type ProjectState = { result?: Chat; waiting?: boolean; offline?: boolean; error?: string }
  const [projects, setProjects] = useState<Record<string, ProjectState>>({})
  const { result, waiting = false, offline = false, error = '' } = projects[model] ?? {}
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
  const serial = useRef(new Map<string, number>())
  const busy = useRef(new Set<string>())
  const chat = result
  async function act(action: Action, fields?: Fields) {
    if (busy.current.has(model)) return false
    const id = (serial.current.get(model) ?? 0) + 1
    serial.current.set(model, id)
    if (action !== 'status') {
      busy.current.add(model)
      update({ waiting: true, error: '' })
    }
    try {
      const response = await fetch('/api/codex', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, model, codexFamily: action === 'send' ? selectedFamily || undefined : undefined, ...fields }), signal: AbortSignal.timeout(action === 'status' ? 12000 : 65000),
      })
      const data = await response.json()
      if (id !== serial.current.get(model)) return false
      if (!response.ok || data.model !== model) throw new Error(data.error || 'Could not reach Codex.')
      update({ result: data, offline: false })
      return true
    } catch (cause) {
      if (id !== serial.current.get(model)) return false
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
    return () => {
      disposed = true
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', poll)
      window.removeEventListener('online', poll)
    }
  }, [model, interval, libraryOpen])
  return { chat, waiting, error, offline, act, models, selectedModel, selectedFamily, chooseModel }
}
