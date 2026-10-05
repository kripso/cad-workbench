import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'

export interface TerminalPanelHandle {
  paste: (text: string) => void
  focus: () => void
}

interface TerminalPanelProps {
  open: boolean
  onClose: () => void
}

type TerminalMessage = { type: 'output'; data: string } | { type: 'status'; connected: boolean }

export const TerminalPanel = forwardRef<TerminalPanelHandle, TerminalPanelProps>(function TerminalPanel({ open, onClose }, ref) {
  const hostRef = useRef<HTMLDivElement>(null)
  const terminalRef = useRef<XTerm | null>(null)
  const fitRef = useRef<FitAddon | null>(null)
  const socketRef = useRef<WebSocket | null>(null)
  const queueRef = useRef<string[]>([])
  const openRef = useRef(open)
  const [connected, setConnected] = useState(false)

  useEffect(() => {
    openRef.current = open
    if (!open) return
    const frame = window.requestAnimationFrame(() => {
      fitRef.current?.fit()
      terminalRef.current?.focus()
    })
    return () => window.cancelAnimationFrame(frame)
  }, [open])

  useImperativeHandle(ref, () => ({
    paste(text) {
      const socket = socketRef.current
      if (socket?.readyState === WebSocket.OPEN) {
        socket.send(JSON.stringify({ type: 'paste', text }))
      } else {
        queueRef.current.push(text)
      }
    },
    focus() {
      terminalRef.current?.focus()
    },
  }), [])

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const terminal = new XTerm({
      allowProposedApi: false,
      cursorBlink: true,
      convertEol: true,
      fontFamily: 'DM Mono, ui-monospace, monospace',
      fontSize: 12,
      lineHeight: 1.28,
      scrollback: 3000,
      theme: {
        background: '#101516',
        foreground: '#d6dfdc',
        cursor: '#e7b77f',
        selectionBackground: '#d99b6050',
        black: '#101516',
        red: '#d67f74',
        green: '#85be9b',
        yellow: '#e2b17d',
        blue: '#84abc5',
        magenta: '#c795ae',
        cyan: '#86c4bf',
        white: '#d6dfdc',
        brightBlack: '#667370',
        brightRed: '#ed9a8e',
        brightGreen: '#a1d4b3',
        brightYellow: '#f1ca96',
        brightBlue: '#a5c9df',
        brightMagenta: '#ddb2c8',
        brightCyan: '#a1dfd8',
        brightWhite: '#f4f6f2',
      },
    })
    const fit = new FitAddon()
    terminal.loadAddon(fit)
    terminal.loadAddon(new WebLinksAddon())
    terminal.open(host)
    terminalRef.current = terminal
    fitRef.current = fit

    let retry = 0
    let disposed = false
    let retryTimer = 0
    const connect = () => {
      if (disposed) return
      const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
      const socket = new WebSocket(`${scheme}//${window.location.host}/terminal`)
      socketRef.current = socket
      socket.addEventListener('open', () => {
        retry = 0
        setConnected(true)
        fit.fit()
        socket.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }))
        for (const text of queueRef.current.splice(0)) socket.send(JSON.stringify({ type: 'paste', text }))
        if (openRef.current) terminal.focus()
      })
      socket.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(String(event.data)) as TerminalMessage
          if (message.type === 'output') terminal.write(message.data)
          if (message.type === 'status') setConnected(message.connected)
        } catch {
          terminal.write(String(event.data))
        }
      })
      socket.addEventListener('close', () => {
        setConnected(false)
        if (disposed) return
        const delay = Math.min(500 * 2 ** retry, 6000)
        retry += 1
        retryTimer = window.setTimeout(connect, delay)
      })
      socket.addEventListener('error', () => socket.close())
    }
    connect()

    const dataSubscription = terminal.onData((data) => {
      const socket = socketRef.current
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'input', data }))
    })
    const resizeSubscription = terminal.onResize(({ cols, rows }) => {
      const socket = socketRef.current
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'resize', cols, rows }))
    })
    const resizeObserver = new ResizeObserver(() => {
      if (host.clientWidth && host.clientHeight) fit.fit()
    })
    resizeObserver.observe(host)

    return () => {
      disposed = true
      window.clearTimeout(retryTimer)
      resizeObserver.disconnect()
      dataSubscription.dispose()
      resizeSubscription.dispose()
      socketRef.current?.close()
      socketRef.current = null
      terminal.dispose()
      terminalRef.current = null
      fitRef.current = null
    }
  }, [])

  return (
    <section className={`terminal-panel${open ? ' open' : ''}`} aria-label="Modeling terminal" aria-hidden={!open}>
      <header className="terminal-header">
        <div className="terminal-title"><span className={`terminal-dot${connected ? ' connected' : ''}`} /> <strong>TERMINAL</strong><span>{connected ? 'CONNECTED · /workspace' : 'CONNECTING'}</span></div>
        <div className="terminal-controls">
          <button type="button" onClick={() => terminalRef.current?.clear()} aria-label="Clear terminal">Clear</button>
          <button type="button" onClick={onClose} aria-label="Close terminal">Close</button>
        </div>
      </header>
      <div className="terminal-screen"><div className="terminal-host" ref={hostRef} /></div>
    </section>
  )
})
