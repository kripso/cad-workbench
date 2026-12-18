import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { Worker } from 'node:worker_threads'
import { createGzip } from 'node:zlib'

export function acceptsGzip(request) {
  return request.headers['accept-encoding']?.split(',').some(entry => {
    const [encoding, ...parameters] = entry.toLowerCase().split(';').map(part => part.trim())
    return encoding === 'gzip' && !parameters.some(parameter => /^q\s*=\s*0(?:\.0*)?$/.test(parameter))
  }) ?? false
}

export function previewStream(source, response, gzip) {
  // pipeline destroys the file stream and compressor if the client switches projects.
  return (gzip ? pipeline(source, createGzip({ level: 3 }), response) : pipeline(source, response))
    .catch(() => response.destroy())
}

export async function serveFaceMeshes(request, response, modelDir, revision) {
  if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end()
  let files, folder
  const facesPath = path.join(modelDir, 'faces')
  const manifestPath = path.join(modelDir, 'manifest.json')
  try {
    folder = await stat(facesPath)
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    if (revision !== manifest.revision) return response.writeHead(409).end()
    if (!manifest.faces.length) return response.writeHead(404).end()
    files = []
    // Keep file order identical to the manifest. Each binary STL has a 32-bit
    // little-endian length prefix so the viewer can preserve its BREP face ID.
    for (const face of manifest.faces) {
      if (!/^[a-z0-9-]+$/.test(face.id)) return response.writeHead(422).end()
      files.push(path.join(facesPath, face.id + '.stl'))
    }
  } catch {
    return response.writeHead(404).end()
  }

  async function* frames() {
    for (const file of files) {
      const info = await stat(file)
      const length = Buffer.allocUnsafe(4)
      length.writeUInt32LE(info.size)
      yield length
      yield* createReadStream(file)
    }
    // A render can replace these paths while they are being read. A missing
    // trailer makes the client reject the whole response instead of mixing revisions.
    const [latest, metadata] = await Promise.all([stat(facesPath), readFile(manifestPath, 'utf8')])
    if (latest.ino !== folder.ino || latest.mtimeMs !== folder.mtimeMs || JSON.parse(metadata).revision !== revision) {
      throw new Error('Preview revision changed')
    }
    yield Buffer.alloc(4)
  }
  const gzip = acceptsGzip(request)
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'private, max-age=300',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
    ...(gzip && { 'Content-Encoding': 'gzip' }),
  })
  await previewStream(Readable.from(frames()), response, gzip)
}

// Includes the manifest and the body meshes the client would download at open.
const automaticPreviewBudget = 4 * 1024 * 1024

export async function lightweightManifest(modelDir) {
  const raw = await readFile(path.join(modelDir, 'manifest.json'), 'utf8')
  const manifest = JSON.parse(raw)
  if (Buffer.byteLength(raw) < automaticPreviewBudget) {
    const sizes = await Promise.all(manifest.features.map(async feature => {
      const file = path.basename(feature.mesh)
      const location = manifest.meshOnly ? modelDir : path.join(modelDir, 'features')
      return stat(path.join(location, file)).then(info => info.size, error => {
        if (error.code !== 'ENOENT') throw error
        // A render can briefly replace a body file. The image and chat can still load.
        return automaticPreviewBudget + 1
      })
    }))
    if (sizes.reduce((total, size) => total + size, Buffer.byteLength(raw)) <= automaticPreviewBudget) return null
  }
  return { ...manifest, faces: [], lightweight: true, compactPreview: true }
}

const previewCache = new Map()
const previewsInProgress = new Map()
let previewWork = Promise.resolve()

async function loadBodyPreview(modelDir, revision, quality) {
  const manifestPath = path.join(modelDir, 'manifest.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  if (revision !== manifest.revision) return null
  const meshDir = manifest.meshOnly ? modelDir : path.join(modelDir, 'features')
  const folder = await stat(meshDir)
  const key = `${modelDir}:${revision}:${quality}:${folder.ino}:${folder.mtimeMs}`
  const cached = previewCache.get(key)
  if (cached) return cached
  if (previewsInProgress.has(key)) return previewsInProgress.get(key)

  // Keep the HTTP event loop available while simplifying large models.
  const work = previewWork.then(async () => {
    const mesh = await new Promise((resolve, reject) => {
      const worker = new Worker(new URL('./preview-geometry.mjs', import.meta.url), {
        execArgv: [],
        workerData: { modelDir, quality, manifest: { meshOnly: manifest.meshOnly, features: manifest.features } },
      })
      worker.once('message', data => resolve(Buffer.from(data.buffer, data.byteOffset, data.byteLength)))
      worker.once('error', reject)
      worker.once('exit', () => reject(new Error('Preview worker exited')))
    })
    const [latest, metadata] = await Promise.all([stat(meshDir), readFile(manifestPath, 'utf8')])
    if (latest.ino !== folder.ino || latest.mtimeMs !== folder.mtimeMs || JSON.parse(metadata).revision !== revision) return null
    if (mesh.length <= 4 * 1024 * 1024) {
      previewCache.set(key, mesh)
      if (previewCache.size > 12) previewCache.delete(previewCache.keys().next().value)
    }
    return mesh
  }).finally(() => previewsInProgress.delete(key))
  previewsInProgress.set(key, work)
  previewWork = work.catch(() => {})
  return work
}

export async function serveBodyPreview(request, response, modelDir, revision, quality = 'light') {
  if (!['light', 'balanced', 'full'].includes(quality)) return response.writeHead(400).end()
  if (request.method !== 'GET') return response.writeHead(405, { Allow: 'GET' }).end()
  let mesh
  try { mesh = await loadBodyPreview(modelDir, revision, quality) }
  catch (error) {
    return response.writeHead(error.code === 'ENOENT' ? 404 : 503).end()
  }
  if (!mesh) return response.writeHead(409).end()
  if (response.destroyed) return
  const gzip = acceptsGzip(request)
  response.writeHead(200, {
    'Content-Type': 'application/octet-stream',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Accept-Encoding',
    ...(gzip && { 'Content-Encoding': 'gzip' }),
  })
  await previewStream(Readable.from([mesh]), response, gzip)
}
