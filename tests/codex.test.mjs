import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCodex, latestModels } from '../codex.mjs'

// A local protocol peer. It never uses an account, credentials or network.
const peer = `#!/usr/bin/env node
import { createInterface } from 'node:readline'
let catalogReads = 0, threads = 0, viewCount = 0
const send = data => console.log(JSON.stringify(data))
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  if (id == null) continue
  const reply = result => send({id,result})
  const signal = (method,params) => send({method,params})
  if (id === 900) {
    signal('item/completed',{threadId:'thread-1',item:{type:'agentMessage',text:'Render images '+viewCount}})
    signal('turn/completed',{threadId:'thread-1',turn:{status:'completed',id:'xyz'}})
    viewCount = 0
    continue
  }
  switch(method) {
    case 'model/list':
      if (params.includeHidden !== false) process.exit(1)
      reply(params.cursor === 'next'
        ? { data: [{model:'alternate', displayName:'Alternate'}, {model:'internal', hidden:true}] }
        : { data: [{model:'standard', displayName:'Standard ' + (++catalogReads), isDefault:true}], nextCursor:'next' })
      break
    case 'account/read': reply({account:{type:'chatgpt',email:'test@example.invalid'}}); break
    case 'thread/start':
    case 'thread/resume':
      if (params.sandbox !== 'workspace-write' || params.approvalPolicy !== 'never') process.exit(1)
      reply({thread:{id:params.threadId || 'thread-' + (++threads)}}); break
    case 'turn/steer':
      if (params.expectedTurnId !== 'xyz' || params.threadId !== 'thread-1') process.exit(1)
      viewCount = params.input.filter(i => i.type === 'image' && i.url.startsWith('data:image/png;base64,')).length
      reply({turnId:'xyz'}); break
    case 'turn/start':
      if (params.input[0].text.endsWith('first attempt') || (params.threadId === 'thread-1' && params.input[0].text.endsWith('retry'))) {
        send({id,error:{message:'First turn failed'}})
        break
      }
      if (params.input[0].text.endsWith('inspect views')) {
        reply({turn:{id:'xyz'}})
        send({method:'item/tool/call',id:900,params:{threadId:params.threadId,turnId:'xyz',tool:'cad_python',arguments:{code:'render'}}})
        break
      }
      if (params.input[0].text.endsWith('initial views')) {
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'Input images '+params.input.filter(i=>i.type==='image').length}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
        break
      }
      if (params.input[0].text.endsWith('check attachments')) {
        const [request, photo] = params.input
        if (!request.text.includes('Prefer flat bases') || request.text.includes('Only for rack') ||
            request.text.includes('Paused') || photo.type !== 'image' || !photo.url.startsWith('data:image/jpeg;base64,')) {
          send({id,error:{message:'Unexpected turn context'}})
          break
        }
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId, item:{type:'agentMessage',text:'Done\\n[[skills:1]]'}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
        break
      }
      if (params.input[0].text.endsWith('change model')) {
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:params.model}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
        break
      }
      reply({turn:{id:'xyz'}})
      signal('item/agentMessage/delta',{threadId:params.threadId,delta:'Working on ' + params.input[0].text.split('\\n')[0]})
      if (params.input[0].text.endsWith('finish')) {
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'All done'}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
      }
      break
    case 'turn/interrupt':
      if (params.turnId !== 'xyz') process.exit(1)
      signal('turn/completed',{threadId:params.threadId,turn:{status:'interrupted',id:'xyz'}})
      reply({}); break
    default: reply({})
  }
}`

test('concurrent projects have independent streams, interruptions and history after restart', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const request = (action, text = '', model = 'bracket') => server.action({ model, action, text, context: 'body' })
  await assert.rejects(request('status', '', '../bad'))
  await Promise.all([request('send', 'start'), request('send', 'other request', 'other')])
  await assert.rejects(request('send', 'duplicate'), /already working/)
  assert.deepEqual((await request('status')).runningModels.sort(), ['bracket', 'other'])
  assert.equal((await request('stop')).progress, null)
  const other = await request('status', '', 'other')
  assert.deepEqual(other.messages.map(m => m.text), ['other request'])
  assert.equal(other.partial, 'Working on Model ID: other')
  assert.deepEqual(other.runningModels, ['other'])
  assert.equal((await request('stop', '', 'other')).progress, null)
  await request('send', 'finish')
  await new Promise(resolve => setTimeout(resolve, 50))
  await server.close()
  server = createCodex(home, home, binary)
  const chat = await request('status')
  assert.deepEqual(chat.messages.map(m => m.text), ['start', 'Stopped.', 'finish', 'All done'])
  await request('send', 'again')
  await request('stop')
  assert.deepEqual((await request('clear')).messages, [])
})

test('chooses a visible Codex model on each turn of the same design', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const status = () => server.action({ action: 'status', model: 'drawer' })
  const send = codexModel => server.action({ action: 'send', model: 'drawer', codexModel, text: 'change model', context: 'drawer' })
  assert.deepEqual((await status()).codexModels.map(m => m.id), ['standard', 'alternate'])
  await assert.rejects(send('internal'), /unavailable/)
  await assert.rejects(send('unknown'), /unavailable/)
  for (const id of ['alternate', 'standard']) {
    await send(id)
    for (let i = 0; i < 50 && (await status()).progress; i++) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual((await status()).messages.filter(m => m.role === 'assistant').map(m => m.text), ['alternate', 'standard'])
})

test('keeps only the latest visible generation per family and follows its default', () => {
  const models = latestModels([
    {model: 'gpt-6.9-astra', isDefault: true},
    {model: 'gpt-6-luna'},
    {model: 'gpt-6.10-astra'},
    {model: 'gpt-6-astra'},
    {model: 'gpt-5.6-luna'},
    {model: 'gpt-7-luna', hidden: true},
    {model: 'gpt-6.1-terra'},
    {model: 'unversioned'},
  ])
  assert.deepEqual(models.map(m => m.id), ['gpt-6.10-astra', 'gpt-6-luna', 'gpt-6.1-terra', 'unversioned'])
  assert.equal(models[0].isDefault, true)
  assert.equal(models[0].family, 'gpt-astra')
  assert.equal(latestModels([{model: 'gpt-7-astra'}])[0].family, models[0].family)
})

test('one daily catalog check across designs, deferred during an active turn', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const status = async (model = 'drawer') => (await server.action({ action: 'status', model })).codexModels[0].name
  assert.equal(await status(), 'Standard 1')
  now += 24 * 60 * 60 * 1000 - 1
  assert.equal(await status('bracket'), 'Standard 1')
  await server.action({ action: 'send', model: 'drawer', text: 'start', context: 'body' })
  now += 1
  assert.equal(await status(), 'Standard 1')
  await server.action({ action: 'stop', model: 'drawer' })
  assert.equal(await status(), 'Standard 2')
  assert.equal(await status('bracket'), 'Standard 2')
})

test('sends scoped preferences and images, then keeps small attachment records across restarts', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const request = (action, data = {}) => server.action({ model: 'drawer', action, ...data })
  const skill = { text: 'Prefer flat bases', enabled: true, model: null }
  await request('saveSkill', { skill })
  await request('saveSkill', { model: 'rack', skill: { ...skill, model: 'rack', text: 'Only for rack' } })
  await request('saveSkill', { skill: { ...skill, text: 'Paused', enabled: false } })
  await assert.rejects(request('saveSkill', { skill }), /already saved/)
  await assert.rejects(request('saveSkill', { skill: { ...skill, model: 'other' } }), /valid skill scope/)
  const turn = { text: 'check attachments', context: 'body', selection: ['Toe deck · Face 13'] }
  await assert.rejects(request('send', { ...turn, photos: ['https://example.invalid/a.jpg'] }), /Invalid/)
  const photos = ['data:image/jpeg;base64,/9j/2Q==']
  await assert.rejects(request('send', { ...turn, photos: Array(5).fill(photos[0]) }), /four photos/)
  await request('send', { ...turn, photos })
  for (let i = 0; i < 50 && (await request('status')).progress; i++) await new Promise(resolve => setTimeout(resolve, 10))
  await server.close()
  server = createCodex(home, home, binary)
  const { messages, skills } = await request('status')
  assert.deepEqual(messages[0].selection, turn.selection)
  assert.deepEqual(messages[1], { role: 'assistant', text: 'Done', used: ['Prefer flat bases'] })
  const directory = path.join(home, '.form-cad', 'photos')
  assert.equal((await readFile(path.join(directory, messages[0].photos[0]))).toString('base64'), '/9j/2Q==')
  const original = skills.find(item => item.text === skill.text)
  const edited = await request('saveSkill', { skill: { ...original, text: 'New preference' } })
  await assert.rejects(request('deleteSkill', { skill: original }), /changed elsewhere/)
  await request('deleteSkill', { skill: edited.skills.find(item => item.id === original.id) })
  assert.equal((await request('clear')).skills.length, 2)
  assert.deepEqual(await readdir(directory), [])
})

test('vision inputs follow the matching model revision, including renders inside a turn', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-vision-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  async function publish(modelId, revision) {
    const folder = path.join(home, 'public/generated/models', modelId)
    await mkdir(folder, { recursive: true })
    const views = {}
    for (const name of ['front', 'top', 'iso']) {
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XwZZVwAAAABJRU5ErkJggg==', 'base64')
      await writeFile(path.join(folder, name + '.png'), png)
      views[name] = { sha256: createHash('sha256').update(png).digest('hex') }
    }
    await writeFile(path.join(folder, 'manifest.json'), JSON.stringify({ modelId, revision, views }))
  }
  let target = 'other'
  const server = createCodex(home, home, binary, async () => {
    await publish(target, '2')
    return { success: true, contentItems: [] }
  })
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  async function send(text) {
    const model = 'bracket'
    let chat = await server.action({ model, action: 'send', text, context: 'assembly' })
    for (let i = 0; i < 80 && chat.progress; i++) {
      await new Promise(resolve => setTimeout(resolve, 10))
      chat = await server.action({ model, action: 'status' })
    }
    assert.equal(chat.progress, null)
    return chat.messages.at(-1).text
  }
  await publish('bracket', '1')
  assert.equal(await send('initial views'), 'Input images 3')
  assert.equal(await send('initial views'), 'Input images 0')
  assert.equal(await send('inspect views'), 'Render images 0')
  target = 'bracket'
  assert.equal(await send('inspect views'), 'Render images 3')
  assert.equal(await send('inspect views'), 'Render images 0')
  await publish('bracket', '3')
  await rm(path.join(home, 'public/generated/models/bracket/top.png'))
  assert.equal(await send('initial views'), 'Input images 0')
})

test('retry starts a fresh thread when the first turn fails', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const send = text => server.action({ model: 'drawer', action: 'send', text, context: 'body' })
  await assert.rejects(send('first attempt'), /First turn failed/)
  const chat = await send('retry')
  assert.deepEqual(chat.messages.map(m => m.text), ['retry'])
  assert.ok(chat.progress)
})
