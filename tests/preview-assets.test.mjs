import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'
import { test } from 'node:test'
import { gunzipSync } from 'node:zlib'
import { lightweightManifest, serveBodyPreview, serveFaceMeshes } from '../preview-assets.mjs'

test('face bundles preserve manifest order, negotiate compression, and reject stale revisions', async t => {
  const modelDir = await mkdtemp(path.join(os.tmpdir(), 'form-preview-'))
  t.after(() => rm(modelDir, { recursive: true, force: true }))
  const b = Buffer.alloc(84, 2)
  const a = Buffer.alloc(134, 1)
  await mkdir(path.join(modelDir, 'faces'))
  await writeFile(path.join(modelDir, 'faces', 'a.stl'), a)
  await writeFile(path.join(modelDir, 'faces', 'b.stl'), b)
  await writeFile(path.join(modelDir, 'manifest.json'), JSON.stringify({ revision: '1', faces: [{ id: 'b' }, { id: 'a' }] }))

  async function get(revision, encoding) {
    const chunks = []
    const response = new Writable({ write(chunk, _, done) { chunks.push(chunk); done() } })
    response.writeHead = (status, headers) => Object.assign(response, { status, headers })
    await serveFaceMeshes({ method: 'GET', headers: { 'accept-encoding': encoding } }, response, modelDir, revision)
    return { status: response.status, headers: response.headers, payload: Buffer.concat(chunks) }
  }

  const encoded = await get('1', 'br, gzip')
  assert.equal(encoded.status, 200)
  assert.equal(encoded.headers['Content-Encoding'], 'gzip')
  assert.equal(encoded.headers.Vary, 'Accept-Encoding')
  const payload = gunzipSync(encoded.payload)
  assert.equal(payload.readUInt32LE(0), b.length)
  assert.deepEqual(payload.subarray(4, 4 + b.length), b)
  const offset = 4 + b.length
  assert.equal(payload.readUInt32LE(offset), a.length)
  assert.deepEqual(payload.subarray(offset + 4, -4), a)
  assert.equal(payload.readUInt32LE(payload.length - 4), 0)
  const plain = await get('1', 'gzip;q=0')
  assert.equal(plain.headers['Content-Encoding'], undefined)
  assert.deepEqual(plain.payload, payload)
  assert.equal((await get('2', 'gzip')).status, 409)
})

test('large previews omit face details while keeping project and export metadata', async t => {
  const modelDir = await mkdtemp(path.join(os.tmpdir(), 'form-preview-'))
  t.after(() => rm(modelDir, { recursive: true, force: true }))
  const manifest = {
    modelId: 'draft',
    sourcePath: 'models/draft.py',
    revision: '2',
    features: [{ id: 'shell', mesh: '/generated/models/draft/features/shell.stl' }],
    faces: [{ id: 'shell-face-1' }],
    faceCount: 1,
    partsArchive: '/generated/models/draft/parts.zip',
  }
  await mkdir(path.join(modelDir, 'features'))
  const mesh = path.join(modelDir, 'features/shell.stl')
  await writeFile(path.join(modelDir, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(mesh, Buffer.alloc(128))
  assert.equal(await lightweightManifest(modelDir), null)
  await writeFile(mesh, Buffer.alloc(4 * 1024 * 1024))
  assert.deepEqual(await lightweightManifest(modelDir), { ...manifest, faces: [], lightweight: true, compactPreview: true })
})

test('compact body geometry retains positions and part order without touching the STLs', async t => {
  const modelDir = await mkdtemp(path.join(os.tmpdir(), 'form-preview-'))
  t.after(() => rm(modelDir, { recursive: true, force: true }))
  const folder = path.join(modelDir, 'features')
  await mkdir(folder)
  const vertices = [0, 0, 0, 1, 0, 0, 0, 1, 0]
  const features = []
  for (const [i, id] of ['first', 'second'].entries()) {
    const stl = Buffer.alloc(134)
    stl.writeUInt32LE(1, 80)
    vertices.forEach((value, j) => stl.writeFloatLE(value + i * 10, 96 + j * 4))
    await writeFile(path.join(folder, id + '.stl'), stl)
    features.push({ id, mesh: `/generated/models/preview/features/${id}.stl` })
  }
  await writeFile(path.join(modelDir, 'manifest.json'), JSON.stringify({ revision: '1', features }))
  const chunks = []
  const response = new Writable({ write(chunk, _, done) { chunks.push(chunk); done() } })
  let status
  response.writeHead = code => { status = code; return response }
  await serveBodyPreview({ method: 'GET', headers: { 'accept-encoding': 'gzip' } }, response, modelDir, '1')
  assert.equal(status, 200)
  const body = gunzipSync(Buffer.concat(chunks))
  for (const [i, { id }] of features.entries()) {
    const offset = i * 56
    assert.equal(body.readUInt32LE(offset), 3)
    assert.equal(body.readUInt32LE(offset + 4), 3)
    const decode = (index, axis) => body.readFloatLE(offset + 8 + axis * 4)
      + body.readFloatLE(offset + 20 + axis * 4) * body.readUInt16LE(offset + 32 + (index * 3 + axis) * 2)
    const order = [0, 1, 2].map(index => body.readUInt16LE(offset + 50 + index * 2))
    const result = order.flatMap(index => [0, 1, 2].map(axis => Math.round(decode(index, axis))))
    assert.deepEqual(result, vertices.map(value => value + i * 10))
    assert.equal((await stat(path.join(folder, id + '.stl'))).size, 134)
  }
})

test('Full uses lossless positions even when a Light preview of the same revision is cached', async t => {
  const { MeshoptDecoder } = await import('meshoptimizer/decoder')
  await MeshoptDecoder.ready
  const root = await mkdtemp(path.join(os.tmpdir(), 'form-cad-preview-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const positions = new Float32Array([0.123456, 0, 0, 1.234567, 0, 0, 0, 1.234567, 0])
  const file = Buffer.alloc(134)
  file.writeUInt32LE(1, 80)
  positions.forEach((value, i) => file.writeFloatLE(value, 96 + i * 4))
  await writeFile(path.join(root, 'model.stl'), file)
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    revision: '1', meshOnly: true, features: [{ mesh: 'model.stl' }],
  }))
  for (const quality of ['light', 'balanced', 'full']) {
    const chunks = []
    const response = new Writable({ write(chunk, _, done) { chunks.push(chunk); done() } })
    response.writeHead = status => { assert.equal(status, 200); return response }
    await serveBodyPreview({ method: 'GET', headers: {} }, response, root, '1', quality)
    if (quality !== 'full') continue
    const bytes = Buffer.concat(chunks)
    const coordsEnd = 16 + bytes.readUInt32LE(8)
    const points = new Float32Array(bytes.readUInt32LE(0) * 3)
    const indices = new Uint16Array(bytes.readUInt32LE(4))
    MeshoptDecoder.decodeVertexBuffer(new Uint8Array(points.buffer), points.length / 3, 12, bytes.subarray(16, coordsEnd))
    MeshoptDecoder.decodeIndexBuffer(new Uint8Array(indices.buffer), indices.length, 2, bytes.subarray(coordsEnd))
    assert.deepEqual(Array.from(indices).flatMap(i => Array.from(points.subarray(3 * i, 3 * i + 3))), Array.from(positions))
  }
})
