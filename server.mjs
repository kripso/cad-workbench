import { createReadStream } from 'node:fs'
import { access, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as pty from 'node-pty'
import { WebSocket, WebSocketServer } from 'ws'

const appDir = path.dirname(fileURLToPath(import.meta.url))
const distDir = path.join(appDir, 'dist')
const workspaceDir = process.env.WORKSPACE_DIR ?? '/workspace'
const generatedDir = path.join(workspaceDir, 'public', 'generated')
const port = Number(process.env.PORT ?? 8000)
const allowedOrigin = process.env.CAD_PUBLIC_ORIGIN ?? ''
const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.ico', 'image/x-icon'],
  ['.glb', 'model/gltf-binary'],
  ['.stl', 'model/stl'],
  ['.step', 'model/step'],
  ['.zip', 'application/zip'],
  ['.brep', 'application/octet-stream'],
])

await access(path.join(distDir, 'index.html'))
await access(path.join(workspaceDir, 'models'))

const clients = new Set()
let outputHistory = ''
let shell = null
let restarting = false
let shuttingDown = false

function broadcast(message) {
  const payload = JSON.stringify(message)
  for (const client of clients) {
    if (client.readyState === WebSocket.OPEN) client.send(payload)
  }
}

function startShell() {
  if (shell || restarting) return
  restarting = false
  shell = pty.spawn('/bin/bash', ['--login', '-i'], {
    name: 'xterm-256color',
    cols: 110,
    rows: 30,
    cwd: workspaceDir,
    env: {
      ...process.env,
      HOME: process.env.HOME ?? '/home/cad',
      SHELL: '/bin/bash',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      LANG: 'C.UTF-8',
      LC_ALL: 'C.UTF-8',
      PATH: `${process.env.HOME ?? '/home/cad'}/.npm-global/bin:${process.env.HOME ?? '/home/cad'}/.local/bin:/workspace/.venv/bin:/usr/local/bin:/usr/bin:/bin`,
    },
  })
  shell.onData((data) => {
    outputHistory = (outputHistory + data).slice(-96_000)
    broadcast({ type: 'output', data })
  })
  shell.onExit(({ exitCode }) => {
    shell = null
    broadcast({ type: 'status', connected: false, exitCode })
    if (shuttingDown) return
    restarting = true
    setTimeout(() => {
      restarting = false
      startShell()
    }, 800)
  })
}

startShell()

async function serveFile(request, response, root, pathname) {
  let decoded
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    response.writeHead(400).end('Bad path')
    return
  }
  const filePath = path.resolve(root, `.${decoded}`)
  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
    response.writeHead(403).end('Forbidden')
    return
  }
  try {
    const info = await stat(filePath)
    if (!info.isFile()) throw new Error('Not a file')
    response.writeHead(200, {
      'Content-Length': info.size,
      'Content-Type': contentTypes.get(path.extname(filePath).toLowerCase()) ?? 'application/octet-stream',
      'Cache-Control': path.basename(filePath) === 'index.html' || decoded.endsWith('.json') ? 'no-store' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
    })
    if (request.method === 'HEAD') response.end()
    else createReadStream(filePath).pipe(response)
  } catch {
    response.writeHead(404).end('Not found')
  }
}

let appearanceWrites = Promise.resolve()

async function readAppearance(file) {
  try { return JSON.parse(await readFile(file, 'utf8')) }
  catch (error) {
    if (error.code === 'ENOENT') return { bodies: {}, faces: {} }
    throw error
  }
}

function appearanceReply(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  response.end(JSON.stringify(data))
}

async function serveAppearance(request, response, modelId) {
  const file = path.join(workspaceDir, 'models', `${modelId}.appearance.json`)
  try {
    const manifest = JSON.parse(await readFile(path.join(generatedDir, 'models', modelId, 'manifest.json'), 'utf8'))
    if (request.method === 'GET') {
      appearanceReply(response, 200, await readAppearance(file))
      return
    }
    if (request.method !== 'PATCH') { appearanceReply(response, 405, { error: 'Use GET or PATCH' }); return }
    if (!allowedOrigin || request.headers.origin !== allowedOrigin) { appearanceReply(response, 403, { error: 'Forbidden origin' }); return }
    let body = ''
    for await (const chunk of request) {
      body += chunk.toString()
      if (body.length > 2048) { appearanceReply(response, 413, { error: 'Request too large' }); return }
    }
    let change
    try { change = JSON.parse(body) }
    catch { appearanceReply(response, 400, { error: 'Invalid JSON' }); return }
    if (!change || !['body', 'face'].includes(change.kind) || typeof change.id !== 'string' || (change.color !== null && (typeof change.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(change.color)))) {
      appearanceReply(response, 400, { error: 'Specify body or face, an ID, and a hex color or null' }); return
    }
    const items = change.kind === 'body' ? manifest.features : manifest.faces
    if (!items.some((item) => item.id === change.id)) { appearanceReply(response, 404, { error: 'Geometry not found' }); return }
    const operation = appearanceWrites.then(async () => {
      const appearance = await readAppearance(file)
      const colors = change.kind === 'body' ? appearance.bodies : appearance.faces
      if (change.kind === 'body') {
        for (const face of manifest.faces) {
          if (face.featureId === change.id) delete appearance.faces[face.id]
        }
      }
      if (change.color === null) delete colors[change.id]
      else colors[change.id] = change.color.toLowerCase()
      await writeFile(`${file}.tmp`, JSON.stringify(appearance, null, 2) + '\n')
      await rename(`${file}.tmp`, file)
      return appearance
    })
    appearanceWrites = operation.catch(() => {})
    appearanceReply(response, 200, await operation)
  } catch (error) {
    appearanceReply(response, error.code === 'ENOENT' ? 404 : 500, { error: error.code === 'ENOENT' ? 'Model not found' : 'Could not save appearance' })
  }
}

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url ?? '/', 'https://cad-workbench.invalid')
  const appearanceRoute = /^\/api\/models\/([a-z0-9]+(?:-[a-z0-9]+)*)\/appearance$/.exec(requestUrl.pathname)
  if (appearanceRoute) { await serveAppearance(request, response, appearanceRoute[1]); return }
  if (requestUrl.pathname === '/api/healthz') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(JSON.stringify({ ok: true, terminal: Boolean(shell) }))
    return
  }
  if (requestUrl.pathname.startsWith('/generated/')) {
    await serveFile(request, response, generatedDir, requestUrl.pathname.slice('/generated'.length))
    return
  }

  const distPath = requestUrl.pathname === '/' ? '/index.html' : requestUrl.pathname
  const requestedFile = path.resolve(distDir, `.${distPath}`)
  try {
    const info = await stat(requestedFile)
    if (info.isFile()) {
      await serveFile(request, response, distDir, distPath)
      return
    }
  } catch {
    // Client routes fall through to the single-page app.
  }
  await serveFile(request, response, distDir, '/index.html')
})

const sockets = new WebSocketServer({ noServer: true, maxPayload: 1_048_576 })
server.on('upgrade', (request, socket, head) => {
  const requestUrl = new URL(request.url ?? '/', 'https://cad-workbench.invalid')
  const origin = request.headers.origin
  if (requestUrl.pathname !== '/terminal' || (allowedOrigin && origin !== allowedOrigin)) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
    socket.destroy()
    return
  }
  sockets.handleUpgrade(request, socket, head, (client) => sockets.emit('connection', client, request))
})

sockets.on('connection', (client) => {
  clients.add(client)
  client.send(JSON.stringify({ type: 'status', connected: Boolean(shell) }))
  if (outputHistory) client.send(JSON.stringify({ type: 'output', data: outputHistory }))
  client.on('message', (raw) => {
    let message
    try {
      message = JSON.parse(raw.toString())
    } catch {
      return
    }
    if (!shell) return
    if (message.type === 'input' && typeof message.data === 'string' && message.data.length <= 65_536) {
      shell.write(message.data)
    } else if (message.type === 'paste' && typeof message.text === 'string' && message.text.length <= 16_384) {
      shell.write(`\u001b[200~${message.text}\u001b[201~`)
    } else if (message.type === 'resize') {
      const cols = Math.max(20, Math.min(300, Math.trunc(Number(message.cols) || 110)))
      const rows = Math.max(8, Math.min(100, Math.trunc(Number(message.rows) || 30)))
      shell.resize(cols, rows)
    }
  })
  client.on('close', () => clients.delete(client))
  client.on('error', () => clients.delete(client))
})

server.listen(port, '0.0.0.0', () => {
  console.log(`FORM/CAD listening on port ${port}`)
})

function shutdown() {
  shuttingDown = true
  shell?.kill()
  for (const client of clients) client.close(1001, 'Server shutting down')
  server.close(() => process.exit(0))
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
