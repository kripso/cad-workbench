import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// The Docker host forbids nested Linux namespaces. Keep the network-disabled
// Landlock runner separate from the Codex client that talks to OpenAI.
export const cadTool = {
  type: 'function', name: 'cad_python',
  description: 'Run a short Python script in the CAD workspace. To inspect a public reference image, use only view_reference("https://...") as the entire code string. Read and edit model files using pathlib, inspect build123d solids, or run the CAD CLI with subprocess. After rendering, the workbench sends front, top and isometric PNGs directly to your conversation. Each call starts fresh. Print concise results. Also runs read_skills() and propose_skill({...}) for the user\'s saved design skills, as your instructions describe.',
  inputSchema: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false },
}

export function executeCad(workspace, code, signal) {
  return new Promise(resolve => {
    const reply = (success, text) => resolve({ success, contentItems: [{ type: 'inputText', text }] })
    if (typeof code !== 'string' || !code || code.length > 200000) return reply(false, 'Invalid Python input')
    const proc = spawn('/opt/cad-sandbox/node_modules/.bin/codex', [
      'sandbox', 'linux', '--full-auto', '-c', 'features.use_legacy_landlock=true', '--',
      path.join(workspace, '.venv/bin/python'), '-',
    ], {
      cwd: workspace, detached: true,
      env: { ...process.env, UV_CACHE_DIR: '/tmp/uv-cache', UV_NO_SYNC: '1', UV_OFFLINE: '1' },
    })
    let output = ''
    const append = chunk => { output = (output + chunk).slice(-48000) }
    const stop = () => {
      if (proc.pid) {
        try { process.kill(-proc.pid, 'SIGKILL') } catch { /* Already exited. */ }
      }
    }
    const timer = setTimeout(stop, 180000)
    signal.addEventListener('abort', stop, { once: true })
    proc.stdout.setEncoding('utf8').on('data', append)
    proc.stderr.setEncoding('utf8').on('data', append)
    proc.on('error', error => reply(false, error.message))
    proc.on('close', status => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      reply(status === 0, output || (status === 0 ? 'Done' : 'CAD command stopped'))
    })
    proc.stdin.on('error', () => {})
    proc.stdin.end(code)
  })
}

// Keep the existing tool signature so saved threads can also view references.
// This operation never evaluates the supplied string as Python.
export function readReference(workspace, url, signal) {
  const script = fileURLToPath(new URL('./public_reference.py', import.meta.url))
  return new Promise((resolve, reject) => {
    const proc = execFile(path.join(workspace, '.venv/bin/python'), ['-I', script],
      { signal, timeout: 20000, maxBuffer: 5000000, env: {} }, (error, stdout) => {
        if (error || !stdout.startsWith('data:image/jpeg;base64,')) reject(new Error('Reference unavailable'))
        else resolve(stdout.trim())
      })
    proc.stdin.on('error', () => {})
    proc.stdin.end(url)
  })
}
