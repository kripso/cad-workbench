import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rename, rm } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const stable = /^\d+\.\d+\.\d+$/
const newer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0
const executable = folder => path.join(folder, 'node_modules/.bin/codex')
export const bundled = executable('/opt/codex')

// Some models require a newer client just to appear in model/list. Stage
// releases beside the bundled client without replacing a running executable.
export async function checkRelease(home, current) {
  const root = path.join(home, '.form-cad', 'releases')
  const options = { cwd: home, timeout: 120000 }
  const { stdout } = await run('npm', ['view', '@openai/codex', 'dist-tags.latest', '--registry=https://registry.npmjs.org', '--fetch-retries=1'], options)
  const version = stdout.trim()
  const installed = (await run(current, ['--version'], options)).stdout.trim().split(' ').at(-1)
  if (!stable.test(version) || !stable.test(installed) || !newer(version, installed)) return current

  const target = path.join(root, version)
  await mkdir(root, { recursive: true, mode: 0o700 })
  try {
    await readFile(path.join(target, 'package.json'))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const stage = await mkdtemp(path.join(root, '.staging-'))
    try {
      await run('npm', ['install', '--prefix', stage, '--registry=https://registry.npmjs.org',
        '--ignore-scripts', '--no-fund', '--no-audit', '@openai/codex@' + version], options)
      const check = await run(executable(stage), ['--version'], options)
      if (!check.stdout.trim().endsWith(' ' + version)) throw new Error('Unexpected Codex client version')
      await rename(stage, target)
    } finally { await rm(stage, { recursive: true, force: true }) }
  }
  // Keep the running client and the candidate. Never touch other home files.
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const folder = path.join(root, entry.name)
    if (entry.isDirectory() && stable.test(entry.name) && folder !== target && executable(folder) !== current) {
      await rm(folder, { recursive: true, force: true })
    }
  }
  return executable(target)
}
