// A direct download can replace an iOS Home Screen app with a document
// preview that has no back button. Never navigate that window to the file.
export async function exportFile(link: HTMLAnchorElement, notify: (message: string) => void) {
  const { href, download } = link
  const copyLink = () => window.prompt('Copy this file link and open it in your browser.', href)
  if (!navigator.share || !navigator.canShare) {
    copyLink()
    return
  }

  let file: File
  try {
    const response = await fetch(href, { cache: 'no-store', signal: AbortSignal.timeout(30000) })
    if (!response.ok) throw new Error('Export unavailable')
    const blob = await response.blob()
    file = new File([blob], download, { type: blob.type })
  } catch {
    notify('Could not load export. Try again.')
    return
  }

  try {
    const data = { files: [file] }
    if (!navigator.canShare(data)) {
      copyLink()
      return
    }
    await navigator.share(data)
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return
    copyLink()
  }
}
