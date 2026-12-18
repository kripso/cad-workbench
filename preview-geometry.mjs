import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { isMainThread, parentPort, workerData } from 'node:worker_threads'
import { MeshoptEncoder, MeshoptSimplifier } from 'meshoptimizer'
import { STLLoader } from 'three/addons/loaders/STLLoader.js'

const loader = new STLLoader()

export async function makePreviewGeometry(modelDir, manifest, quality = 'light') {
  await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready])
  const parts = []
  for (const feature of manifest.features) {
    const directory = manifest.meshOnly ? modelDir : path.join(modelDir, 'features')
    const source = await readFile(path.join(directory, path.basename(feature.mesh)))
    const geometry = loader.parse(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength))
    const positions = geometry.getAttribute('position').array
    parts.push(encodeBody(positions, quality))
  }
  return Buffer.concat(parts)
}

function encodeBody(positions, quality) {
  const remap = MeshoptSimplifier.generatePositionRemap(positions, 3)
  // Full preserves every triangle. Reduced levels are for the viewer only.
  const triangles = quality === 'full' ? remap : MeshoptSimplifier.simplify(
    remap, positions, 3, Math.min(remap.length, 3 * 2400),
    quality === 'balanced' ? 0.065 : 0.25, ['ErrorAbsolute', 'Permissive'],
  )[0]
  const [indexMap, vertexCount] = MeshoptEncoder.reorderMesh(triangles, true, true)
  const compact = new Float32Array(vertexCount * 3)
  for (let vertex = 0; vertex < indexMap.length; vertex++) {
    const target = indexMap[vertex]
    if (target === 0xffffffff) continue
    compact.set(positions.subarray(vertex * 3, vertex * 3 + 3), target * 3)
  }
  if (quality === 'full') {
    // Lossless position and triangle streams. No coordinate quantization.
    const coords = MeshoptEncoder.encodeVertexBuffer(new Uint8Array(compact.buffer), vertexCount, 12)
    const indices = MeshoptEncoder.encodeIndexBuffer(new Uint8Array(triangles.buffer, triangles.byteOffset, triangles.byteLength), triangles.length, 4)
    const header = Buffer.alloc(16)
    header.writeUInt32LE(vertexCount, 0)
    header.writeUInt32LE(triangles.length, 4)
    header.writeUInt32LE(coords.length, 8)
    header.writeUInt32LE(indices.length, 12)
    return Buffer.concat([header, coords, indices])
  }
  const step = quality === 'balanced' ? 0.001 : 0.01
  const origin = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < compact.length; i++) {
    origin[i % 3] = Math.min(origin[i % 3], compact[i])
    max[i % 3] = Math.max(max[i % 3], compact[i])
  }
  if (!vertexCount || !triangles.length || !max.every(Number.isFinite) || !origin.every(Number.isFinite)) {
    throw new Error('Empty or invalid preview geometry')
  }
  const scales = max.map((value, axis) => Math.max(step, (value - origin[axis]) / 65535))
  const header = Buffer.alloc(32)
  header.writeUInt32LE(vertexCount, 0)
  header.writeUInt32LE(triangles.length, 4)
  for (let axis = 0; axis < 3; axis++) {
    header.writeFloatLE(origin[axis], 8 + axis * 4)
    header.writeFloatLE(scales[axis], 20 + axis * 4)
  }
  const coords = Buffer.allocUnsafe(compact.length * 2)
  for (let i = 0; i < compact.length; i++) coords.writeUInt16LE(Math.round((compact[i] - origin[i % 3]) / scales[i % 3]), i * 2)
  const indices = vertexCount <= 65536 ? Uint16Array.from(triangles) : triangles
  return Buffer.concat([header, coords, Buffer.from(indices.buffer)])
}

if (!isMainThread) {
  const mesh = await makePreviewGeometry(workerData.modelDir, workerData.manifest, workerData.quality)
  parentPort.postMessage(mesh)
}
