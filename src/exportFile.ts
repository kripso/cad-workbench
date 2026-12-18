import { useEffect, useRef, useState, type MouseEvent } from 'react'

type PreparedFile = { file: File; href: string }

export function useExportFile() {
  const request = useRef<AbortController | null>(null)
  const [preparing, setPreparing] = useState('')
  const [prepared, setPrepared] = useState<PreparedFile | null>(null)
  const [error, setError] = useState('')
  useEffect(() => () => request.current?.abort(), [])

  function cancel() {
    request.current?.abort()
    request.current = null
    setPreparing('')
    setPrepared(null)
    setError('')
  }

  // iOS requires a fresh tap for the share sheet after a long download.
  async function share() {
    if (!prepared) return
    const { file, href } = prepared
    const data = { files: [file] }
    try {
      if (navigator.canShare?.(data)) await navigator.share(data)
      else window.prompt('Copy this file link and open it in your browser.', href)
      cancel()
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return
      window.prompt('Copy this file link and open it in your browser.', href)
    }
  }

  async function handleExport(event: MouseEvent<HTMLAnchorElement>) {
    const { href, download } = event.currentTarget
    const standalone = window.matchMedia('(display-mode: standalone)').matches ||
      ('standalone' in navigator && navigator.standalone)
    if (!standalone && !event.currentTarget.pathname.startsWith('/api/')) return
    event.preventDefault()
    if (request.current && !request.current.signal.aborted) return
    const controller = new AbortController()
    request.current = controller
    setError('')
    setPrepared(null)
    setPreparing(download)
    try {
      const response = await fetch(href, { cache: 'no-store', signal: controller.signal })
      if (!response.ok) {
        const problem = await response.json().catch(() => null)
        throw new Error(problem?.error || 'Could not prepare the file. Try again.')
      }
      const blob = await response.blob()
      if (controller.signal.aborted) return
      if (standalone) {
        setPrepared({ file: new File([blob], download, { type: blob.type }), href })
      } else {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(blob)
        link.download = download
        link.click()
        window.setTimeout(() => URL.revokeObjectURL(link.href), 60000)
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : 'Export failed. Try again.')
    } finally {
      if (request.current === controller) {
        request.current = null
        setPreparing('')
      }
    }
  }

  return { handleExport, preparing, prepared, share, cancel, error }
}
