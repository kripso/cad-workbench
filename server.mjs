import { photoName } from './chat-photos.mjs'
import { homedir } from 'node:os'
import { createCodex } from './codex.mjs'
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { createReadStream } from 'node:fs'
import { access, mkdir, rm, readFile, rename, stat, writeFile } from 'node:fs/promises'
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

const runImport = promisify(execFile)
const maxUpload = 32 * 1024 * 1024
let importing = false

async function importModel(request, response, filename) {
  const reply = (status, error) => appearanceReply(response, status, { error })
  if (request.method !== 'POST') return reply(405, 'Use POST')
  if (!allowedOrigin || request.headers.origin !== allowedOrigin) return reply(403, 'Forbidden origin')
  if (importing) return reply(409, 'Another import is running. Try again shortly.')
  const ext = path.extname(filename).toLowerCase()
  if (!['.step', '.stp', '.stl'].includes(ext)) return reply(400, 'Choose a STEP or STL file.')
  const format = ext === '.stl' ? 'stl' : 'step'
  const slug = path.parse(filename).name.toLowerCase().slice(0, 60).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const id = (slug || 'import') + '-' + randomUUID().slice(0, 12).replace('-', '')
  const directory = path.join(workspaceDir, 'imports')
  const original = path.join(directory, id + '.' + format)
  importing = true
  let saved = false
  try {
    let size = 0
    const chunks = []
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      size += chunk.length
      if (size > maxUpload) {
        request.resume()
        return reply(413, 'Files must be 32 MB or smaller.')
      }
      chunks.push(chunk)
    }
    if (!size) return reply(400, 'The file is empty.')
    await mkdir(directory, { recursive: true })
    await writeFile(original, Buffer.concat(chunks), { flag: 'wx' })
    saved = true
    await runImport(path.join(workspaceDir, '.venv/bin/python'), ['-m', 'cad_cli.import_file', id, format],
      { cwd: workspaceDir, timeout: 120000, killSignal: 'SIGKILL' })
    appearanceReply(response, 201, { id })
  } catch (error) {
    console.error('CAD import failed', error.message.slice(-500))
    if (saved) {
      await Promise.all([original, path.join(workspaceDir, 'models', id + '.py'),
        path.join(generatedDir, 'models', id)].map(file => rm(file, { recursive: true, force: true }).catch(console.error)))
    }
    reply(422, error.killed ? 'Import timed out. Try a smaller model.' :
      'Could not read the file. Choose a solid STEP or a valid STL mesh.')
  } finally {
    importing = false
  }
}

const codex = createCodex(workspaceDir)
async function serveCodex(request, response) {
  const fail = (status, error) => appearanceReply(response, status, { error })
  if (request.method !== 'POST' || !allowedOrigin || request.headers.origin !== allowedOrigin) {
    return fail(403, 'Use the private workbench to connect to Codex.')
  }
  if (request.headers['content-type'] !== 'application/json') return fail(415, 'Expected JSON.')
  let body = ''
  request.setEncoding('utf8')
  for await (const chunk of request) {
    body += chunk
    if (body.length > 8200000) return fail(413, 'Remove a photo and try again.')
  }
  let data
  try { data = JSON.parse(body) } catch { return fail(400, 'Invalid request.') }
  if (!['status', 'login', 'logout', 'cancelLogin', 'send', 'retry', 'stop', 'clear', 'saveSkill', 'deleteSkill'].includes(data?.action)) {
    return fail(400, 'Unknown action.')
  }
  try {
    appearanceReply(response, 200, await codex.action(data))
  } catch (error) {
    fail(400, error.message.slice(0, 360))
  }
}

const server = createServer(async (request, response) => {
  const requestUrl = new URL(request.url ?? '/', 'https://cad-workbench.invalid')
  if (requestUrl.pathname.startsWith('/api/chat-photos/')) {
    const name = requestUrl.pathname.slice('/api/chat-photos/'.length)
    if (request.method !== 'GET' || !photoName.test(name) ||
        (request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'same-origin')) {
      response.writeHead(404).end()
      return
    }
    try {
      const photo = await readFile(path.join(homedir(), '.form-cad', 'photos', name))
      response.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, no-store',
        'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' })
      response.end(photo)
    } catch { response.writeHead(404).end() }
    return
  }
  if (requestUrl.pathname === '/api/projects') {
    if (request.method !== 'POST' || !allowedOrigin || request.headers.origin !== allowedOrigin) {
      return appearanceReply(response, 403, { error: 'Use the private workbench to manage projects.' })
    }
    if (request.headers['content-type'] !== 'application/json') return appearanceReply(response, 415, { error: 'Expected JSON.' })
    try {
      let body = ''
      request.setEncoding('utf8')
      for await (const chunk of request) {
        body += chunk
        if (body.length > 2048) return appearanceReply(response, 413, { error: 'Project name is too long.' })
      }
      const result = await codex.manageProject(JSON.parse(body))
      return appearanceReply(response, 200, result)
    } catch (error) {
      return appearanceReply(response, 400, { error: error.code ? 'Could not update the project. Try again.' : error.message })
    }
  }
  if (requestUrl.pathname === '/generated/catalog.json') {
    try {
      const library = await codex.projects()
      const raw = await readFile(path.join(generatedDir, 'catalog.json'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return '{"activeModelId":"","models":[]}'
      })
      const catalog = JSON.parse(raw)
      catalog.models = catalog.models.filter(model => !library.projects[model.id]?.removed)
      return appearanceReply(response, 200, { ...catalog, library })
    } catch {
      return appearanceReply(response, 503, { error: 'Could not load projects.' })
    }
  }
  if (requestUrl.pathname === '/api/codex') {
    await serveCodex(request, response).catch(() => response.destroy())
    return
  }
  if (requestUrl.pathname === '/api/import') {
    await importModel(request, response, requestUrl.searchParams.get('name') ?? '')
    return
  }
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
  if (!shell) startShell()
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
  void codex.recover().catch(() => console.warn('Could not check for queued requests.'))
  console.log(`FORM/CAD listening on port ${port}`)
})

function shutdown() {
  shuttingDown = true
  const saved = codex.close()
  shell?.kill()
  for (const client of clients) client.close(1001, 'Server shutting down')
  server.close(async () => { await saved; process.exit(0) })
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
