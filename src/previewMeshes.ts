export async function loadPreviewMeshes(items: { mesh: string }[], revision: string, faces: boolean, signal: AbortSignal) {
  const query = `?revision=${encodeURIComponent(revision)}`
  if (faces) {
    const model = /^\/generated\/models\/([a-z0-9-]+)\/faces\//.exec(items[0].mesh)?.[1]
    if (model) {
      const response = await fetch(`/api/models/${model}/face-meshes${query}`, { signal })
      if (response.ok && response.headers.get('Content-Type') === 'application/octet-stream') {
        return unpackFaces(await response.arrayBuffer(), items.length)
      }
      // Vite and older servers can still serve the original individual meshes.
      if (!response.ok && response.status !== 404) throw new Error('Could not load face meshes')
      await response.body?.cancel()
    }
  }
  return Promise.all(items.map(async ({ mesh }) => {
    const response = await fetch(mesh + query, { signal })
    if (!response.ok) throw new Error('Could not load preview mesh')
    return response.arrayBuffer()
  }))
}

function unpackFaces(buffer: ArrayBuffer, count: number) {
  const view = new DataView(buffer)
  const meshes = []
  let offset = 0
  for (let index = 0; index < count; index++) {
    const length = view.getUint32(offset, true)
    offset += 4
    if (length < 84 || length > buffer.byteLength - offset - 4) throw new Error('Incomplete face mesh')
    meshes.push(buffer.slice(offset, offset + length))
    offset += length
  }
  if (offset + 4 !== buffer.byteLength || view.getUint32(offset, true) !== 0) throw new Error('Incomplete face preview')
  return meshes
}

export type PreviewQuality = 'light' | 'balanced' | 'full'

export async function loadCompactBodies(model: string, revision: string, count: number, quality: PreviewQuality, signal: AbortSignal) {
  const response = await fetch(`/api/models/${model}/body-preview?revision=${encodeURIComponent(revision)}&quality=${quality}`, { signal })
  if (!response.ok || response.headers.get('Content-Type') !== 'application/octet-stream') throw new Error('Could not load compact preview')
  const decoder = quality === 'full' ? (await import('meshoptimizer/decoder')).MeshoptDecoder : null
  await decoder?.ready
  const view = new DataView(await response.arrayBuffer())
  const bodies: { positions: Float32Array; indices: Uint16Array | Uint32Array }[] = []
  let offset = 0
  for (let body = 0; body < count; body++) {
    const vertices = view.getUint32(offset, true)
    const length = view.getUint32(offset + 4, true)
    const wide = vertices > 65536
    const indexSize = wide ? 4 : 2
    if (decoder) {
      const coordsSize = view.getUint32(offset + 8, true)
      const indicesSize = view.getUint32(offset + 12, true)
      offset += 16
      if (!vertices || !length || length % 3 || offset + coordsSize + indicesSize > view.byteLength) {
        throw new Error('Invalid full preview')
      }
      const positions = new Float32Array(vertices * 3)
      const indices = wide ? new Uint32Array(length) : new Uint16Array(length)
      decoder.decodeVertexBuffer(new Uint8Array(positions.buffer), vertices, 12, new Uint8Array(view.buffer, offset, coordsSize))
      offset += coordsSize
      decoder.decodeIndexBuffer(new Uint8Array(indices.buffer), length, indexSize, new Uint8Array(view.buffer, offset, indicesSize))
      offset += indicesSize
      bodies.push({ positions, indices })
      continue
    }
    const end = offset + 32 + vertices * 6 + length * indexSize
    if (!vertices || !length || length % 3 || end > view.byteLength) throw new Error('Invalid body mesh')
    const origin = [0, 1, 2].map(axis => view.getFloat32(offset + 8 + axis * 4, true))
    const scale = [0, 1, 2].map(axis => view.getFloat32(offset + 20 + axis * 4, true))
    offset += 32
    const positions = new Float32Array(vertices * 3)
    const indices = wide ? new Uint32Array(length) : new Uint16Array(length)
    for (let i = 0; i < positions.length; i++, offset += 2) {
      positions[i] = origin[i % 3] + scale[i % 3] * view.getUint16(offset, true)
    }
    for (let i = 0; i < length; i++, offset += indexSize) {
      indices[i] = wide ? view.getUint32(offset, true) : view.getUint16(offset, true)
    }
    bodies.push({ positions, indices })
  }
  if (offset !== view.byteLength) throw new Error('Unexpected mesh data')
  return bodies
}
