import { executeCad } from './cad-tool.mjs'
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'

// `cad render` saves a model's source as versions/<model>/<id>.py with an
// optional <id>.png thumbnail and the <id>.json colours used with it. IDs are nanosecond timestamps, as in cad_cli.
const versionFile = /^(\d{19})\.py$/
export const versionId = /^\d{19}$/

async function saved(folder) {
  const files = await readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return []
    throw error
  })
  return { files, ids: files.map(file => versionFile.exec(file)?.[1]).filter(Boolean).sort() }
}

function optional(file) {
  return readFile(file).catch(error => {
    if (error.code === 'ENOENT') return null
    throw error
  })
}

const readSource = (workspace, model) => optional(path.join(workspace, 'models', model + '.py'))
const colorFile = (workspace, model) => path.join(workspace, 'models', model + '.appearance.json')

async function copyColors(origin, destination) {
  await copyFile(origin, destination).catch(error => {
    if (error.code !== 'ENOENT') throw error
    return rm(destination, { force: true })
  })
}

export async function listVersions(workspace, model) {
  const folder = path.join(workspace, 'versions', model)
  const { files, ids } = await saved(folder)
  const source = ids.length ? await readSource(workspace, model) : null
  const latest = source && await readFile(path.join(folder, ids.at(-1) + '.py'))
  return ids.reverse().map((id, index) => ({
    id,
    savedAt: Number(id.slice(0, 13)),
    thumbnail: files.includes(id + '.png'),
    // Only the newest version can match: every changed render adds one.
    current: index === 0 && !!latest && latest.equals(source),
  }))
}

// Renders save versions themselves. This covers the state before a request:
// models rendered before versioning existed and edits that were never rendered.
// With `create` off it only records new colours on the version they apply to.
export async function saveVersion(workspace, model, create = true) {
  const source = await readSource(workspace, model)
  if (!source) return
  const folder = path.join(workspace, 'versions', model)
  const { ids } = await saved(folder)
  const colors = colorFile(workspace, model)
  if (ids.length && (await readFile(path.join(folder, ids.at(-1) + '.py'))).equals(source)) {
    // Colours picked since then belong to this same source.
    return copyColors(colors, path.join(folder, ids.at(-1) + '.json'))
  }
  if (!create) return
  const id = String(BigInt(Date.now()) * 1000000n)
  await mkdir(folder, { recursive: true })
  await copyColors(colors, path.join(folder, id + '.json'))
  await writeFile(path.join(folder, id + '.tmp'), source)
  await rename(path.join(folder, id + '.tmp'), path.join(folder, id + '.py'))
  // Keep the newest 50, as `cad render` does.
  for (const expired of ids.slice(0, Math.max(0, ids.length - 49))) {
    for (const suffix of ['.py', '.png', '.json']) await rm(path.join(folder, expired + suffix), { force: true })
  }
}

// A saved source was written by an agent. Render it in the same network-disabled
// sandbox as its own turns, which also stops it after three minutes.
async function runRestore(workspace, model, version) {
  const code = 'import sys\nfrom cad_cli.cli import main\n' +
    `sys.exit(main(["restore", ${JSON.stringify(model)}, ${JSON.stringify(version)}]))\n`
  const result = await executeCad(workspace, code, new AbortController().signal)
  if (!result.success) throw new Error(result.contentItems[0].text.slice(-500))
}

// The CLI restores the source and colours, then renders them. It undoes both
// when the render fails, but cannot once it has timed out or crashed.
export async function restoreVersion(workspace, model, version, run = runRestore) {
  const source = path.join(workspace, 'models', model + '.py')
  const colors = colorFile(workspace, model)
  const [previous, previousColors] = await Promise.all([readFile(source), optional(colors)])
  try { await run(workspace, model, version) }
  catch (error) {
    console.warn('Version restore failed', model, version, error.message)
    await writeFile(source, previous)
    if (previousColors) await writeFile(colors, previousColors)
    else await rm(colors, { force: true })
    throw new Error('Could not restore this version. The model is unchanged.', { cause: error })
  }
}

export async function serveThumbnail(response, workspace, model, version) {
  const file = path.join(workspace, 'versions', model, version + '.png')
  try {
    const info = await stat(file)
    if (!info.isFile() || info.size > 2_000_000) throw new Error('Not a thumbnail')
    response.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': info.size,
      'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff' })
    response.end(await readFile(file))
  } catch { response.writeHead(404).end() }
}
