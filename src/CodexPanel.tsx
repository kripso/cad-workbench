import { useEffect, useRef, useState } from 'react'
import { ImagePlus, BookOpen, Brain, MessageCircle, ArrowUp, ArrowUpRight, Box, Check, ChevronDown, ChevronLeft, ChevronsLeftRight, CircleUserRound, Copy, ExternalLink, Layers, LoaderCircle, PanelRightClose, ScanLine, Square, SquarePen, WifiOff, X } from 'lucide-react'
import { SkillsPanel } from './SkillsPanel'
import { chatPhoto } from './chatPhoto'
import type { useCodex } from './useCodex'

type Connection = ReturnType<typeof useCodex>

const effortNames: Record<string, string> = { none: 'No thinking', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' }
const effortName = (effort: string) => effortNames[effort] ?? effort.charAt(0).toUpperCase() + effort.slice(1)
// The composer is narrow on phones, so its button uses compact names.
const effortButton = (effort: string) => ({ none: 'Off', minimal: 'Min', xhigh: 'X-High' } as Record<string, string>)[effort] ?? effortName(effort)

export function Account({ connection }: { connection: Connection }) {
  const { chat, waiting, error, offline, act } = connection
  const [copied, setCopied] = useState(false)
  const login = chat?.login
  return <div className="account-content">
    <CircleUserRound size={42} strokeWidth={1.4} />
    {offline ? <><h3>Connection lost</h3><p>We’ll reconnect automatically when the workbench is available.</p>
      <button className="secondary" onClick={() => void act('status')}>Retry now</button></>
      : !chat ? <p>Connecting to Codex…</p> : chat.account ? <>
      <h3>Connected to Codex</h3>
      <p>{chat.account.email}</p>
      <p>Codex can update models in this shared workbench. Anyone with access to it can use this account.</p>
      <button className="secondary" disabled={waiting || !!chat.runningModels?.length} onClick={() => void act('logout')}>Sign out</button>
    </> : login ? <>
      <h3>Finish signing in</h3>
      <p>Copy your one-time code, then enter it on OpenAI’s sign-in page. Return here when you’re done.</p>
      <button className="device-code" onClick={async () => {
        try { await navigator.clipboard.writeText(login.code); setCopied(true) }
        catch { window.prompt('Copy your code', login.code) }
      }}>{login.code}{copied ? <Check /> : <Copy size={18}/>}</button>
      <a className="primary" href={login.url} target="_blank" rel="noopener noreferrer">Continue to OpenAI <ExternalLink size={16}/></a>
      <p className="help">If prompted, enable device code login in ChatGPT security settings.</p>
      <button className="secondary" disabled={waiting} onClick={() => { setCopied(false); void act('cancelLogin') }}>Cancel sign-in</button>
    </> : <>
      <h3>Design with Codex</h3>
      <p>Describe a part or tap one in the viewer. Codex can edit the model, check the geometry and update your preview.</p>
      <button className="primary" disabled={waiting} onClick={() => void act('login')}>{waiting && <LoaderCircle className="spin" size={18}/>} Sign in with ChatGPT</button>
      <p className="help">Your account connects to this private workbench. Only sign in if everyone with access is trusted.</p>
    </>}
    {(error || chat?.authError) && <p role="alert">{error || chat?.authError}</p>}
  </div>
}

type Props = {
  connection: Connection
  modelName: string
  skillsOpen: boolean
  setSkillsOpen: (open: boolean) => void
  close: () => void
  signIn: () => void
  photos: string[]
  setPhotos: (photos: string[]) => void
  draft: string
  setDraft: (value: string) => void
  submit: () => void
  selection: string
  clear: () => void
  creating: boolean
  pendingPins?: { retry?: () => void }
  ready: boolean
}

function DesignMark() {
  return <svg className="design-mark" viewBox="0 0 96 84" fill="none" stroke="currentColor" strokeLinejoin="round" aria-hidden="true">
    <g opacity=".32" strokeDasharray="2 4">
      <path d="M7 36 83 2M13 2l76 34M7 48l76 34M13 82l76-34M48 4v76"/>
      <path d="M18 18v48m60-48v48"/>
    </g>
    <path d="M18 25 48 11l30 14-30 14z" fill="#326254"/>
    <path d="M18 25v33l30 15V39z" fill="#213934"/>
    <path d="M78 25v33L48 73V39z" fill="#192d2a"/>
    <path d="M33 18l30 14m-30 0 30-14" opacity=".5"/>
    <g fill="currentColor" stroke="none">
      <circle cx="18" cy="25" r="2"/><circle cx="78" cy="25" r="2"/><circle cx="48" cy="39" r="2"/>
    </g>
  </svg>
}

export function CodexPanel({ connection, modelName, skillsOpen, setSkillsOpen, close, signIn, photos, setPhotos, draft, setDraft, submit, selection, clear, creating, pendingPins, ready }: Props) {
  const { chat, pending, discard, waiting, error, offline, act, models, selectedModel, selectedFamily, chooseModel, selectedEffort, chooseEffort } = connection
  const [processing, setProcessing] = useState(false)
  const [photoError, setPhotoError] = useState('')
  const [preview, setPreview] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  const photoDialog = useRef<HTMLDialogElement>(null)
  async function attach(files: File[]) {
    if (!files.length || processing || waiting) return
    setPhotoError('')
    if (files.length + photos.length > 4) {
      setPhotoError('Attach up to four photos per message.')
      return
    }
    setProcessing(true)
    const next = [...photos]
    try {
      for (const file of files) next.push(await chatPhoto(file))
      setPhotos(next)
    } catch { setPhotoError('Could not read the photo. Try a JPEG or PNG.') }
    finally { setProcessing(false) }
  }
  function viewPhoto(url: string) {
    setPreview(url)
    photoDialog.current?.showModal()
  }
  const log = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const stick = useRef(true)
  const messages = chat?.messages ?? []
  const visible = pending ? [...messages, { ...pending, role: 'user' as const, used: undefined }] : messages
  const sending = !!pending && waiting
  const signedOut = !offline && chat && !chat.account
  const disabled = !!pendingPins || !!pending || offline || !chat || waiting || !!chat.progress || !ready || processing || (!draft.trim() && !photos.length)
  const subject = selection ? 'the selection' : 'this model'
  const suggestions = creating ? [
    { icon: Box, label: 'Start with a shape', prompt: 'Create a rounded box with these dimensions in mm: ' },
    { icon: Layers, label: 'Design a printable part', prompt: 'Design a part for 3D printing that ' },
  ] : [
    { icon: ChevronsLeftRight, label: 'Adjust dimensions', prompt: `Change the dimensions of ${subject} to ` },
    { icon: ScanLine, label: 'Check printability', prompt: `Check ${subject} for thin walls, overhangs and printing clearances. Explain any issues before making edits.` },
  ]
  useEffect(() => {
    const area = log.current
    if (!area) return
    const observer = new ResizeObserver(() => {
      if (stick.current) area.scrollTop = area.scrollHeight
    })
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (stick.current && log.current) log.current.scrollTop = log.current.scrollHeight
  }, [chat?.partial, visible.length, chat?.progress, chat?.proposals?.length, skillsOpen])
  useEffect(() => {
    if (!input.current) return
    input.current.style.height = 'auto'
    input.current.style.height = Math.min(input.current.scrollHeight, 108) + 'px'
  }, [draft, skillsOpen])

  return <section className="codex-panel" aria-label="Codex conversation">
    <header className="chat-head">
      <button className="icon-btn back" onClick={close} aria-label="Close Codex chat"><ChevronLeft/></button>
      <div className="chat-title"><strong>Codex</strong><small>{modelName}</small></div>
      {!skillsOpen && !pending && !!chat?.messages.length && !chat.progress && <button className="icon-btn" disabled={waiting || offline}
        aria-label="New conversation" title="New conversation" onClick={() => {
          if (window.confirm('Clear this conversation and start a new one? The model will stay unchanged.')) void act('clear')
        }}><SquarePen size={19}/></button>}
      <button className="icon-btn collapse" onClick={close} title="Return to model" aria-label="Close Codex chat"><PanelRightClose/></button>
    </header>
    <div className="conversation-tabs" role="group" aria-label="Codex views">
      <button aria-pressed={!skillsOpen} onClick={() => setSkillsOpen(false)}><MessageCircle size={16}/>Chat{skillsOpen && chat?.progress && <span className="activity-dot"/>}</button>
      <button aria-pressed={skillsOpen} onClick={() => setSkillsOpen(true)}><BookOpen size={16}/>Skills</button>
    </div>
    <div hidden={!skillsOpen} className="skills-view">
      <SkillsPanel connection={connection} modelName={modelName} signIn={signIn}/>
    </div>
    <div hidden={skillsOpen} ref={log} className="chat-log" role="log" onScroll={event => {
      const area = event.currentTarget
      stick.current = area.scrollHeight - area.scrollTop - area.clientHeight < 60
    }}>
      {!visible.length && !chat?.progress && <div className="chat-welcome">
        <DesignMark/>
        <h3>{creating ? 'Start a new design' : selection ? 'Edit your selection' : 'What would you like to change?'}</h3>
        <p>{creating ? 'Describe the shape, size and fit you need.' : selection
          ? 'Your next message will include the selected geometry.'
          : 'Ask about the whole model or select a part in the viewer.'}</p>
        {ready && !draft && <div className="suggestions">
          {suggestions.map(({ icon: Icon, label, prompt }) => <button key={label} onClick={() => {
            setDraft(prompt)
            input.current?.focus()
          }}><Icon size={18}/>{label}<ArrowUpRight size={16}/></button>)}
        </div>}
      </div>}
      {visible.map((message, index) => <div key={index} className={message.role}>
        {!!message.selection?.length && <div className="sent-selection">{message.selection.map((label, i) =>
          <span key={i}><Box size={14}/>{label}</span>)}</div>}
        {!!message.photos?.length && <div className="chat-photos">{message.photos.map((name, i) => {
          const url = pending && message.requestId === pending.requestId ? name : '/api/chat-photos/' + name
          return <button key={i} onClick={() => viewPhoto(url)}><img alt={`Attached photo ${i + 1}`} src={url}/></button>
        })}</div>}
        {message.text}
        {!!message.used?.length && <details className="used-skills"><summary>{message.used.length === 1 ? '1 skill used' : `${message.used.length} skills used`}</summary>
          {message.used.map((text, i) => <p key={i}>{text}</p>)}
        </details>}
      </div>)}
      {chat?.partial && <div className="assistant">{chat.partial}</div>}
      {chat?.proposals?.map(item => <section key={item.id} className="skill-suggestion" aria-label="Suggested skill">
        <small><BookOpen size={14}/>{item.replaces ? 'Update a skill?' : 'Save as a skill?'} · {item.model ? 'This design' : 'All designs'}</small>
        <p>{item.text}</p>
        {item.replaces && <p className="replaced-skill">Replaces: {item.replaces.text}</p>}
        <div>
          <button className="secondary" disabled={waiting || offline} onClick={() => void act('dismissSkill', { proposal: item.id })}>Dismiss</button>
          <button className="primary" disabled={waiting || offline || !chat.account} onClick={() => void act('acceptSkill', { proposal: item.id })}><Check size={16}/>Save</button>
        </div>
      </section>)}
    </div>
    <dialog className="photo-dialog" ref={photoDialog} aria-label="Photo preview" onClose={() => setPreview('')}
      onClick={event => { if (event.currentTarget === event.target) photoDialog.current?.close() }}>
      <button className="icon-btn" aria-label="Close photo" onClick={() => photoDialog.current?.close()}><X/></button>
      {preview && <img src={preview} alt="Full attachment"/>}
    </dialog>
    <div hidden={skillsOpen} className="chat-footer">
      {sending ? <div className="chat-status" role="status"><LoaderCircle size={16} className="spin"/>Sending…</div>
        : offline ? <div className="chat-status offline" role="status"><WifiOff size={16}/>Reconnecting…<button onClick={() => void act('status')}>Retry</button></div>
        : !chat ? <div className="chat-status" role="status"><LoaderCircle size={16} className="spin"/>Connecting…</div>
        : chat.progress ? <div className="chat-status" role="status"><LoaderCircle size={16} className="spin"/>Saved · {chat.progress}</div>
        : pending ? <div className="chat-status offline" role="status">Delivery unconfirmed
          <button onClick={discard}>Discard</button>
          <button onClick={() => signedOut ? signIn() : void act('send', pending)}>{signedOut ? 'Sign in' : 'Send again'}</button>
        </div>
        : chat.retryId && <div className="chat-status" role="status">Request saved
          <button disabled={waiting} onClick={() => signedOut ? signIn() : void act('retry', { requestId: chat.retryId! })}>{signedOut ? 'Sign in' : 'Retry request'}</button>
        </div>}
      {!offline && (error || chat?.error) && <div role="alert" className="chat-error">{error || chat?.error}</div>}
      {pendingPins && <div className="chat-status" role="status">
        {pendingPins.retry ? <>Could not load pinned dimensions.<button onClick={pendingPins.retry}>Retry</button></> : 'Loading pinned dimensions…'}
      </div>}
      {photoError && <button className="chat-error" role="alert" onClick={() => setPhotoError('')}>{photoError} ×</button>}
      <form className="composer" onSubmit={event => {
        event.preventDefault()
        if (disabled) return
        stick.current = true
        input.current?.blur()
        if (signedOut) signIn()
        else submit()
      }}>
        {!sending && selection && <button type="button" className="selection-chip" onClick={clear} aria-label={`Clear selection, ${selection}`}><Box size={15}/><span>{selection}</span><X size={14}/></button>}
        {!sending && !!photos.length && <div className="chat-photos">{photos.map((url, i) => <div key={i}>
          <button type="button" onClick={() => viewPhoto(url)}><img src={url} alt={`Photo ${i + 1}`}/></button>
          <button type="button" aria-label={`Remove photo ${i + 1}`} disabled={waiting || processing}
            onClick={() => { setPhotos(photos.filter((_, n) => n !== i)); setPhotoError('') }}><X size={15}/></button>
        </div>)}</div>}
        <textarea rows={1} onPaste={event => {
          const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
          if (files.length) { event.preventDefault(); void attach(files) }
        }} ref={input} disabled={!ready || sending} value={sending ? '' : draft} maxLength={8000} aria-label="Message Codex"
          placeholder={!ready ? 'Choose a model to start…' : creating ? 'Describe your new model…' : selection ? 'Ask about this selection…' : 'Ask Codex…'}
          onChange={event => setDraft(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && !event.shiftKey && matchMedia('(pointer: fine)').matches) {
              event.preventDefault()
              event.currentTarget.form?.requestSubmit()
            }
          }}/>
        <div className="composer-tools">
          <input ref={picker} type="file" accept="image/*" multiple hidden aria-label="Choose photos" onChange={event => {
            const files = Array.from(event.target.files || [])
            event.target.value = ''
            void attach(files)
          }}/>
          <button className="attach-photo" type="button" aria-label="Add photos" title="Add photos" disabled={!ready || processing || waiting}
            onClick={() => picker.current?.click()}>{processing ? <LoaderCircle className="spin" size={19}/> : <ImagePlus size={20}/>}</button>
          {chat?.account && <label className="model-picker">
            <span>{selectedModel?.name || 'Unavailable'}</span><ChevronDown size={14}/>
            <select aria-label="Codex model" value={selectedFamily || ''} disabled={waiting || !models.length || !!chat.progress}
              onChange={event => chooseModel(event.target.value)}>
              <option value="">Automatic · latest default</option>
              {models.map(item => <option key={item.id} value={item.family}>{item.name}</option>)}
            </select>
          </label>}
          {chat?.account && !!selectedModel?.efforts?.length && <label className="model-picker thinking-picker" title="Thinking">
            <Brain size={15}/><span>{selectedEffort || selectedModel.defaultEffort ? effortButton(selectedEffort || selectedModel.defaultEffort!) : 'Default'}</span><ChevronDown size={14}/>
            <select aria-label="Thinking" value={selectedEffort} disabled={waiting || !!chat.progress}
              onChange={event => chooseEffort(event.target.value)}>
              <option value="">{selectedModel.defaultEffort ? `Default · ${effortName(selectedModel.defaultEffort)}` : 'Default'}</option>
              {selectedModel.efforts.filter(item => item !== selectedModel.defaultEffort || item === selectedEffort).map(item => <option key={item} value={item}>{effortName(item)}</option>)}
            </select>
          </label>}
          {signedOut && <button type="button" className="sign-in" onClick={signIn}><CircleUserRound size={17}/>{chat.login ? 'Finish sign-in' : 'Sign in with ChatGPT'}</button>}
          {chat?.progress ? <button type="button" className="send" disabled={waiting || offline} aria-label="Stop Codex" onClick={() => void act('stop')}><Square size={15} fill="currentColor"/></button>
            : <button type="submit" className="send" aria-label="Send to Codex" disabled={disabled}>{waiting ? <LoaderCircle size={18} className="spin"/> : <ArrowUp size={22} strokeWidth={2.6}/>}</button>}
        </div>
      </form>
    </div>
  </section>
}
