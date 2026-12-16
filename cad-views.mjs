import { createHash } from 'node:crypto'
import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

const views = [
  ['front', 'Front · looking along +Y, Z up'],
  ['top', 'Top · looking down from +Z, Y up'],
  ['iso', 'Isometric · from +X, −Y, +Z'],
]

// Bind all three images to the published revision. The manifest is committed
// last, so a concurrent render may briefly have replaced just some PNGs.
export async function readViews(workspace, model, previous) {
  const folder = path.join(workspace, 'public', 'generated', 'models', model)
  try {
    const { revision, modelId, views: records } = JSON.parse(await readFile(path.join(folder, 'manifest.json'), 'utf8'))
    if (modelId !== model || !records || !revision || revision === previous) return null
    const images = await Promise.all(views.map(async ([name, label]) => {
      const file = path.join(folder, name + '.png')
      if ((await stat(file)).size > 2_000_000) throw new Error('View too large')
      const data = await readFile(file)
      if (data.toString('hex', 0, 8) !== '89504e470d0a1a0a' ||
          createHash('sha256').update(data).digest('hex') !== records[name]?.sha256) {
        throw new Error('Mismatched CAD view')
      }
      return { label, url: 'data:image/png;base64,' + data.toString('base64') }
    }))
    return { revision, images }
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('Skipped incomplete CAD views for', model)
    return null
  }
}

export function viewInput(snapshot) {
  return snapshot.images.flatMap(({ label, url }) => [
    { type: 'text', text: 'Current assembly · ' + label },
    { type: 'image', url },
  ])
}
