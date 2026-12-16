import { randomUUID } from 'node:crypto'
import { mkdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const photoName = /^[a-f0-9-]{36}\.jpg$/

export async function removePhotos(directory, messages) {
  for (const name of messages.flatMap(message => message.photos ?? [])) {
    if (photoName.test(name)) await unlink(path.join(directory, 'photos', name)).catch(() => {})
  }
}

export async function storePhotos(directory, photos) {
  if (!Array.isArray(photos) || photos.length > 4) throw new Error('Attach up to four photos.')
  const buffers = photos.map(url => {
    const prefix = 'data:image/jpeg;base64,'
    if (typeof url !== 'string' || !url.startsWith(prefix) || url.length > 2000000) {
      throw new Error('Invalid or oversized photo.')
    }
    const data = Buffer.from(url.slice(prefix.length), 'base64')
    if (data.length < 4 || data.readUInt16BE() !== 0xffd8 || data.readUInt16BE(data.length - 2) !== 0xffd9) {
      throw new Error('Could not read the photo.')
    }
    return data
  })
  const folder = path.join(directory, 'photos')
  const names = []
  if (buffers.length) await mkdir(folder, { recursive: true, mode: 0o700 })
  try {
    for (const buffer of buffers) {
      const name = randomUUID() + '.jpg'
      await writeFile(path.join(folder, name), buffer, { flag: 'wx', mode: 0o600 })
      names.push(name)
    }
    return names
  } catch {
    await removePhotos(directory, [{ photos: names }])
    throw new Error('Could not save your photos. Please retry.')
  }
}
