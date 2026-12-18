import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { listVersions, restoreVersion, saveVersion } from '../versions.mjs'

test('saves the source before an edit and marks the matching version current', async () => {
  const workspace = await mkdtemp(path.join(os.tmpdir(), 'form-versions-'))
  try {
    const folder = path.join(workspace, 'versions', 'part')
    const source = path.join(workspace, 'models', 'part.py')
    await saveVersion(workspace, 'part')
    assert.deepEqual(await listVersions(workspace, 'part'), [])

    await mkdir(path.dirname(source))
    await mkdir(folder, { recursive: true })
    await writeFile(source, 'rendered')
    await writeFile(path.join(folder, '1000000000000000000.py'), 'rendered')
    await writeFile(path.join(folder, '1000000000000000000.png'), 'png')
    await writeFile(path.join(folder, 'notes.py'), 'ignored')
    await saveVersion(workspace, 'part')
    assert.deepEqual(await listVersions(workspace, 'part'),
      [{ id: '1000000000000000000', savedAt: 1000000000000, thumbnail: true, current: true }])

    await writeFile(source, 'edited by hand')
    assert.equal((await listVersions(workspace, 'part'))[0].current, false)
    await saveVersion(workspace, 'part', false)
    assert.equal((await listVersions(workspace, 'part')).length, 1)
    await saveVersion(workspace, 'part')
    await saveVersion(workspace, 'part')
    const versions = await listVersions(workspace, 'part')
    assert.equal(versions.length, 2)
    assert.deepEqual(versions.map(version => [version.current, version.thumbnail]), [[true, false], [false, true]])
    assert.equal((await readdir(folder)).some(file => file.endsWith('.tmp')), false)

    // History stays bounded even when nothing is rendered between requests.
    for (let i = 0; i < 50; i++) await writeFile(path.join(folder, String(1500000000000000000n + BigInt(i)) + '.py'), 'old ' + i)
    await writeFile(source, 'edited again')
    await saveVersion(workspace, 'part')
    assert.equal((await listVersions(workspace, 'part')).length, 50)
    await writeFile(source, 'edited by hand')
    await saveVersion(workspace, 'part')
    versions.splice(0, 2, ...(await listVersions(workspace, 'part')).slice(0, 2))

    // Colours follow the version they were used with.
    const colors = path.join(workspace, 'models', 'part.appearance.json')
    await writeFile(colors, 'red')
    await saveVersion(workspace, 'part', false)
    assert.equal(await readFile(path.join(folder, versions[0].id + '.json'), 'utf8'), 'red')

    // A restore that is killed part-way leaves the model as it was.
    const killed = Object.assign(new Error('timeout'), { killed: true })
    await assert.rejects(restoreVersion(workspace, 'part', versions[1].id, async () => {
      await writeFile(source, 'half restored')
      await rm(colors)
      throw killed
    }), /The model is unchanged/)
    assert.equal(await readFile(source, 'utf8'), 'edited by hand')
    assert.equal(await readFile(colors, 'utf8'), 'red')
  } finally { await rm(workspace, { recursive: true, force: true }) }
})
