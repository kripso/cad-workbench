import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createCodex, latestModels } from '../codex.mjs'
import { parseProposal, skillNotice, skillRef } from '../workbench-skills.mjs'
import { parseProjectName } from '../projects.mjs'

// A local protocol peer. It never uses an account, credentials or network.
const peer = `#!/usr/bin/env node
import { createInterface } from 'node:readline'
let catalogReads = 0, threads = 0, viewCount = 0, skillThread, skillRef, nameThread, named
const send = data => console.log(JSON.stringify(data))
for await (const line of createInterface({input:process.stdin})) {
  const {id,method,params} = JSON.parse(line)
  if (id == null) continue
  const reply = result => send({id,result})
  const signal = (method,params) => send({method,params})
  if (id === 901 || id === 902) {
    const { success, contentItems } = JSON.parse(line).result
    const text = contentItems[0].text
    const tool = (id, code) => send({method:'item/tool/call',id,params:{threadId:skillThread,turnId:'xyz',tool:'cad_python',arguments:{code}}})
    const finish = text => {
      signal('item/completed',{threadId:skillThread,item:{type:'agentMessage',text}})
      signal('turn/completed',{threadId:skillThread,turn:{status:'completed',id:'xyz'}})
    }
    if (id === 901) {
      skillRef = text.split('[')[1]?.split(']')[0]
      if (!text.includes('] all designs: Prefer flat bases') || text.includes('Only for rack') || text.includes('Paused')) finish('Wrong skills')
      else tool(902, 'propose_skill({"text": "Use 3 mm walls", "scope": "design"})')
    } else finish(success ? 'Done\\n[[skills:' + skillRef + ']]' : 'Proposal failed')
    continue
  }
  if (id === 903 || id === 904) {
    const { success } = JSON.parse(line).result
    const tool = (id, code) => send({method:'item/tool/call',id,params:{threadId:nameThread,turnId:'xyz',tool:'cad_python',arguments:{code}}})
    if (id === 903) {
      named = success
      tool(904, 'name_project("Another Name")')
    } else {
      signal('item/completed',{threadId:nameThread,item:{type:'agentMessage',text:'Named ' + named + ' ' + success}})
      signal('turn/completed',{threadId:nameThread,turn:{status:'completed',id:'xyz'}})
    }
    continue
  }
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
        : { data: [{model:'standard', displayName:'Standard ' + (++catalogReads), isDefault:true, defaultReasoningEffort:'medium', supportedReasoningEfforts:[{reasoningEffort:'low',description:'Fast'},{reasoningEffort:'medium',description:'Balanced'},{reasoningEffort:'xhigh',description:'Deep'}]}], nextCursor:'next' })
      break
    case 'account/read': reply({account:{type:'chatgpt',email:'test@example.invalid'}}); break
    case 'thread/start':
    case 'thread/resume':
      if (params.config?.web_search !== 'live' || params.useSearchMcp !== false) process.exit(1)
      if (params.sandbox !== 'workspace-write' || params.approvalPolicy !== 'never') process.exit(1)
      reply({thread:{id:params.threadId || 'thread-' + (++threads)}}); break
    case 'turn/steer':
      if (params.expectedTurnId !== 'xyz' || params.threadId !== 'thread-1') process.exit(1)
      viewCount = params.input.filter(i => i.type === 'image' && i.url.startsWith('data:image/png;base64,')).length
      reply({turnId:'xyz'}); break
    case 'turn/start':
      if (params.threadId === 'thread-1' && params.input[0].text.endsWith('first attempt')) {
        send({id,error:{message:'First turn failed'}})
        break
      }
      if (params.input[0].text.endsWith('first attempt')) {
        reply({turn:{id:'xyz'}})
        const ok = params.input[0].text.includes('original geometry') && params.input[1]?.url === 'data:image/jpeg;base64,/9j/2Q=='
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:ok ? 'Retried' : 'Missing input'}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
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
        if (request.text.includes('Prefer flat bases') || !request.text.includes('1 saved skill is in scope. Call read_skills()') ||
            photo.type !== 'image' || !photo.url.startsWith('data:image/jpeg;base64,')) {
          send({id,error:{message:'Unexpected turn context'}})
          break
        }
        reply({turn:{id:'xyz'}})
        skillThread = params.threadId
        send({method:'item/tool/call',id:901,params:{threadId:params.threadId,turnId:'xyz',tool:'cad_python',arguments:{code:'read_skills()'}}})
        break
      }
      if (params.input[0].text.endsWith('name it')) {
        reply({turn:{id:'xyz'}})
        if (!params.input[0].text.includes('name_project("Name")')) {
          signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'Not asked'}})
          signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
          break
        }
        nameThread = params.threadId
        send({method:'item/tool/call',id:903,params:{threadId:params.threadId,turnId:'xyz',tool:'cad_python',arguments:{code:'name_project("  Shelf Rail Bracket ")'}}})
        break
      }
      if (params.input[0].text.endsWith('after rollback')) {
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'Rollback ' + params.input[0].text.includes('rolled this model back')}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
        break
      }
      if (params.input[0].text.endsWith('guide check')) {
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:'Guide ' + params.input[0].text.includes('propose_skill(')}})
        signal('turn/completed',{threadId:params.threadId,turn:{status:'completed',id:'xyz'}})
        break
      }
      if (params.input[0].text.endsWith('change model')) {
        reply({turn:{id:'xyz'}})
        signal('item/completed',{threadId:params.threadId,item:{type:'agentMessage',text:params.model + (params.effort ? ' ' + params.effort : '')}})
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
  const other = await waitForChat(server, 'other', chat => chat.partial)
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
  const send = (codexModel, codexEffort) => server.action({ action: 'send', model: 'drawer', codexModel, codexEffort, text: 'change model', context: 'drawer' })
  const { codexModels } = await status()
  assert.deepEqual(codexModels.map(m => m.id), ['standard', 'alternate'])
  assert.deepEqual(codexModels.map(({ efforts, defaultEffort }) => ({ efforts, defaultEffort })),
    [{ efforts: ['low', 'medium', 'xhigh'], defaultEffort: 'medium' }, { efforts: [], defaultEffort: null }])
  await assert.rejects(send('internal'), /unavailable/)
  await assert.rejects(send('unknown'), /unavailable/)
  // Each turn names its level; an unknown level or a model without levels uses the default.
  for (const [id, effort] of [['alternate', 'xhigh'], ['standard', 'xhigh'], ['standard', undefined], ['standard', 'ultra']]) {
    await send(id, effort)
    for (let i = 0; i < 50 && (await status()).progress; i++) await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.deepEqual((await status()).messages.filter(m => m.role === 'assistant').map(m => m.text),
    ['alternate', 'standard xhigh', 'standard medium', 'standard medium'])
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
  const { messages, proposals } = await request('status')
  assert.deepEqual(messages[0].selection, turn.selection)
  assert.deepEqual(messages[1], { role: 'assistant', text: 'Done', used: ['Prefer flat bases'] })
  assert.deepEqual(proposals.map(({ text, model }) => ({ text, model })), [{ text: 'Use 3 mm walls', model: 'drawer' }])
  await assert.rejects(request('acceptSkill', { proposal: 'missing' }), /no longer available/)
  const accepted = await request('acceptSkill', { proposal: proposals[0].id })
  assert.deepEqual(accepted.proposals, [])
  const skills = accepted.skills
  assert.ok(skills.some(item => item.text === 'Use 3 mm walls' && item.model === 'drawer' && item.enabled))
  const directory = path.join(home, '.form-cad', 'photos')
  assert.equal((await readFile(path.join(directory, messages[0].photos[0]))).toString('base64'), '/9j/2Q==')
  const original = skills.find(item => item.text === skill.text)
  const edited = await request('saveSkill', { skill: { ...original, text: 'New preference' } })
  await assert.rejects(request('deleteSkill', { skill: original }), /changed elsewhere/)
  await request('deleteSkill', { skill: edited.skills.find(item => item.id === original.id) })
  assert.equal((await request('clear')).skills.length, 3)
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
  const model = 'drawer'
  const { messages } = await server.action({ model, action: 'send', text: 'first attempt', context: 'original geometry',
    photos: ['data:image/jpeg;base64,/9j/2Q=='], selection: ['Face 2'] })
  const failed = await waitForChat(server, model, chat => chat.retryId)
  assert.equal(failed.error, 'First turn failed')
  assert.equal(failed.retryId, messages[0].requestId)
  await server.action({ action: 'retry', model, requestId: failed.retryId })
  const done = await waitForChat(server, model, chat => !chat.progress)
  assert.deepEqual(done.messages.map(m => m.text), ['first attempt', 'Retried'])
  assert.deepEqual(done.messages[0].selection, ['Face 2'])
  assert.equal(done.retryId, undefined)
})

test('the library recovers a saved draft and reply without resuming or starting work', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const model = 'design-one'
  const text = 'Use https://example.invalid/round-box?tracking=private and finish'
  await server.action({ model, action: 'send', text, context: 'new design' })
  for (let i = 0; i < 50 && (await server.action({ model, action: 'status' })).progress; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  await server.close()
  server = createCodex(home, home, binary)
  const library = () => server.action({ model: 'workspace', action: 'status', includeDrafts: true })
  const result = await library()
  assert.deepEqual(result.runningModels, [])
  assert.deepEqual(result.savedDrafts, [{ id: model, title: 'Use round box and finish', replied: true }])
  const reopened = await server.action({ model, action: 'status' })
  assert.deepEqual(reopened.messages.map(item => item.text), [text, 'All done'])
  assert.equal(reopened.progress, null)
  await server.action({ model, action: 'clear' })
  assert.deepEqual((await library()).savedDrafts, [])
})

test('Codex names a new draft from its first request, once', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const model = 'design-rail'
  const send = () => server.action({ model, action: 'send', text: 'A bracket for my 25 mm shelf rail, name it', context: 'new design' })
  await send()
  const named = await waitForChat(server, model, chat => !chat.progress)
  assert.deepEqual(named.messages.map(item => item.text).at(-1), 'Named true false')
  assert.equal(named.title, 'Shelf Rail Bracket')
  await send()
  assert.equal((await waitForChat(server, model, chat => !chat.progress)).messages.at(-1).text, 'Not asked')
  await server.action({ model, action: 'clear' })
  await server.close()
  server = createCodex(home, home, binary)
  assert.equal((await server.action({ model, action: 'status' })).title, 'Shelf Rail Bracket')
  await send()
  assert.equal((await waitForChat(server, model, chat => !chat.progress)).messages.at(-1).text, 'Not asked')
  assert.deepEqual((await server.action({ model: 'workspace', action: 'status', includeDrafts: true })).savedDrafts,
    [{ id: model, title: 'Shelf Rail Bracket', replied: true }])
  // Only new drafts are named. Imports and renamed drafts keep their names.
  await server.action({ model: 'drawer', action: 'send', text: 'name it', context: 'body' })
  assert.equal((await waitForChat(server, 'drawer', chat => !chat.progress)).messages.at(-1).text, 'Not asked')
  await mkdir(path.join(home, 'models'))
  await writeFile(path.join(home, 'models', 'design-abc123.py'), '')
  await server.action({ model: 'design-abc123', action: 'send', text: 'name it', context: 'imported design.step' })
  assert.equal((await waitForChat(server, 'design-abc123', chat => !chat.progress)).messages.at(-1).text, 'Not asked')
  await server.manageProject({ id: 'design-mine', action: 'rename', name: 'Mine' })
  await server.action({ model: 'design-mine', action: 'send', text: 'name it', context: 'new design' })
  assert.equal((await waitForChat(server, 'design-mine', chat => !chat.progress)).messages.at(-1).text, 'Not asked')
})

test('a project name is one short line', () => {
  assert.equal(parseProjectName('name_project( "Rail \\"Clip\\" Mount" )'), 'Rail "Clip" Mount')
  for (const code of ['name_project("")', 'name_project("   ")', 'name_project("' + 'x'.repeat(61) + '")',
    'name_project("Two\\nLines")', "name_project('Single')", 'name_project("Bad \\x")', 'name_project("A") + 1']) {
    assert.throws(() => parseProjectName(code), /name_project/, code)
  }
})

test('threads started before the skill guide receive it once, new threads only in their instructions', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-guide-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  await mkdir(path.join(home, '.form-cad'), { recursive: true })
  await writeFile(path.join(home, '.form-cad', 'legacy.json'), JSON.stringify({ threadId: 'thread-old', messages: [] }))
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  async function reply(model) {
    const count = (await server.action({ model, action: 'status' })).messages.length
    await server.action({ model, action: 'send', text: 'guide check', context: 'body' })
    return (await waitForChat(server, model, chat => chat.messages.length === count + 2 && !chat.progress)).messages.at(-1).text
  }
  assert.equal(await reply('legacy'), 'Guide true')
  assert.equal(await reply('legacy'), 'Guide false')
  assert.equal(await reply('fresh'), 'Guide false')
})

async function waitForChat(server, model, condition) {
  for (let i = 0; i < 120; i++) {
    const chat = await server.action({ model, action: 'status' })
    if (condition(chat)) return chat
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  assert.fail('Timed out waiting for chat state')
}

test('acknowledges a saved request before Codex responds, even if the client never polls again', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer.replace("case 'thread/start':", "case 'thread/start': await new Promise(resolve => setTimeout(resolve, 150))"), { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const model = 'design-upload'
  const request = { model, action: 'send', requestId: 'original', text: 'finish', context: 'face 27' }
  const file = path.join(home, '.form-cad', model + '.json')
  const read = async () => JSON.parse(await readFile(file, 'utf8'))
  const receipt = await server.action(request)
  assert.ok(receipt.progress)
  const saved = await read()
  assert.equal(saved.job.context, 'face 27')
  assert.equal(saved.messages[0].requestId, 'original')
  // Docker Desktop's bind mount can briefly return ENOENT during a rename.
  // Require the initial receipt above and the final reply on disk, without client polling.
  let completed
  for (let i = 0; i < 100; i++) {
    await new Promise(resolve => setTimeout(resolve, 10))
    try { completed = await read() }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    if (completed && !completed.job) break
  }
  assert.deepEqual(completed?.messages.map(item => item.text), ['finish', 'All done'])
  await server.close()
  server = createCodex(home, home, binary)
  await server.recover()
  const duplicate = await server.action(request)
  assert.equal(duplicate.progress, null)
  assert.deepEqual(duplicate.messages.map(item => item.text), ['finish', 'All done'])
})

test('startup runs only undispatched work and leaves ambiguous edits for explicit retry', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const folder = path.join(home, '.form-cad')
  await mkdir(folder)
  for (const model of ['queued', 'dispatched', 'unrelated']) {
    const job = { id: model, owner: model === 'unrelated' ? 'other@example.invalid' : 'test@example.invalid',
      context: 'body', codexModel: 'standard', skills: [], queued: model !== 'dispatched' }
    const messages = [{ role: 'user', text: 'finish', requestId: model, photos: [] }]
    await writeFile(path.join(folder, model + '.json'), JSON.stringify({ job, messages }))
  }
  await server.recover()
  const done = await waitForChat(server, 'queued', chat => !chat.progress)
  assert.deepEqual(done.messages.map(item => item.text), ['finish', 'All done'])
  for (const model of ['dispatched', 'unrelated']) {
    const chat = await server.action({ action: 'status', model })
    assert.equal(chat.progress, null)
    assert.equal(chat.retryId, model)
    assert.equal(chat.messages.length, 1)
  }
  await assert.rejects(server.action({ action: 'retry', requestId: 'unrelated', model: 'unrelated' }), /original account/)
  await server.action({ action: 'retry', requestId: 'dispatched', model: 'dispatched' })
  const retried = await waitForChat(server, 'dispatched', chat => !chat.progress)
  assert.deepEqual(retried.messages.map(item => item.text), ['finish', 'All done'])
})

test('a failed history write neither acknowledges nor dispatches the request', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const model = 'drawer'
  await mkdir(path.join(home, '.form-cad', model + '.json.tmp'), { recursive: true })
  await assert.rejects(server.action({ model, action: 'send', text: 'finish', context: 'body',
    photos: ['data:image/jpeg;base64,/9j/2Q=='] }), /Could not save your request/)
  const chat = await server.action({ action: 'status', model })
  assert.deepEqual(chat.messages, [])
  assert.deepEqual(chat.runningModels, [])
  assert.deepEqual(await readdir(path.join(home, '.form-cad', 'photos')), [])
})

test('project names persist across restarts without changing geometry or conversations', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  let server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const id = 'design-one'
  await server.action({ model: id, action: 'send', text: 'finish', context: 'assembly' })
  await waitForChat(server, id, chat => !chat.progress)
  await Promise.all([id, 'drawer'].map(model => server.manageProject({ id: model, action: 'rename', name: '  My ' + model + '  ' })))
  await assert.rejects(server.manageProject({ id, action: 'rename', name: '  ' }), /name/)
  await assert.rejects(server.manageProject({ id: '../other', action: 'trash', name: 'Other' }), /Select/)
  await server.close()
  server = createCodex(home, home, binary)
  const status = () => server.action({ model: id, action: 'status', includeDrafts: true })
  assert.equal((await server.projects()).projects.drawer.name, 'My drawer')
  const result = await status()
  assert.equal(result.savedDrafts[0].title, 'My design-one')
  assert.deepEqual(result.messages.map(m => m.text), ['finish', 'All done'])
  await server.action({ model: id, action: 'send', text: 'working', context: 'body' })
  await assert.rejects(server.manageProject({ id, action: 'trash', name: 'Draft' }), /Stop Codex/)
  await server.action({ model: id, action: 'stop' })
  const { projects } = await server.manageProject({ id, action: 'trash', name: 'Draft' })
  assert.deepEqual((await status()).savedDrafts, [])
  await assert.rejects(server.action({ model: id, action: 'send', text: 'working', context: 'body' }), /deleted/)
  await server.manageProject({ id, action: 'restore', token: projects[id].trash })
  assert.equal((await status()).savedDrafts[0].title, 'My design-one')
})

test('permanent deletion requires the current Trash entry and removes only its project files', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const server = createCodex(home, home, binary)
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const files = id => [`models/${id}.py`, `models/${id}.appearance.json`, `imports/${id}.step`,
    `imports/${id}.stl`, `public/generated/models/${id}/manifest.json`]
  const id = 'design-test'
  const other = 'design-test-other'
  for (const file of [...files(id), ...files(other)]) {
    const target = path.join(home, file)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, file)
  }
  const receipt = await server.action({ model: id, action: 'send', text: 'finish', context: 'body', photos: ['data:image/jpeg;base64,/9j/2Q=='] })
  await waitForChat(server, id, chat => !chat.progress)
  const trash = async () => (await server.manageProject({ id, action: 'trash', name: 'Test' })).projects[id].trash
  await assert.rejects(server.manageProject({ id, action: 'purge' }), /Trash/)
  const old = await trash()
  await server.manageProject({ id, action: 'restore', token: old })
  const token = await trash()
  await assert.rejects(server.manageProject({ id, action: 'purge', token: old }), /Trash/)
  for (const file of files(id)) assert.equal(await readFile(path.join(home, file), 'utf8'), file)
  await server.manageProject({ id, action: 'purge', token })
  const photo = receipt.messages[0].photos[0]
  for (const file of [...files(id), `.form-cad/${id}.json`, `.form-cad/photos/${photo}`]) {
    await assert.rejects(readFile(path.join(home, file)), { code: 'ENOENT' })
  }
  for (const file of files(other)) assert.equal(await readFile(path.join(home, file), 'utf8'), file)
  assert.deepEqual((await server.action({ model: id, action: 'status' })).messages, [])
  assert.deepEqual((await server.projects()).projects[id], { removed: true })
})

test('a rollback waits for Codex to stop and is mentioned once on the next turn', async t => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'form-cad-'))
  const binary = path.join(home, 'peer.mjs')
  await writeFile(binary, peer, { mode: 0o700 })
  const restored = []
  const server = createCodex(home, home, binary, undefined, async (...call) => { restored.push(call) })
  t.after(async () => {
    await server.close()
    await rm(home, { recursive: true, force: true })
  })
  const version = '1000000000000000000'
  const send = text => server.action({ model: 'bracket', action: 'send', text, context: 'body' })
  await assert.rejects(server.restoreModel('bracket', '../1'), /Choose a version/)
  await send('start')
  await assert.rejects(server.restoreModel('bracket', version), /Stop Codex/)
  await server.action({ model: 'bracket', action: 'stop' })
  await server.restoreModel('bracket', version)
  assert.deepEqual(restored, [[home, 'bracket', version]])
  for (const reply of ['Rollback true', 'Rollback false']) {
    await send('after rollback')
    await waitForChat(server, 'bracket', chat => !chat.progress && chat.messages.at(-1).text === reply)
  }
})

test('reads skills on demand and validates suggested skills', () => {
  const flat = { id: 'abc123-uuid', revision: 'r1', text: 'Prefer flat bases', model: null, enabled: true }
  assert.deepEqual(skillNotice([], undefined, true), { seen: 'none', text: '' })
  assert.match(skillNotice([], 'r1', false).text, /No saved skills are in scope now/)
  assert.match(skillNotice([flat], undefined, true).text, /^1 saved skill is in scope\. Call read_skills/)
  assert.match(skillNotice([flat], 'r0', false).text, /changed since you last read them/)
  assert.equal(skillNotice([flat], 'r1', false).text, '')
  const call = data => 'propose_skill(' + JSON.stringify(data) + ')'
  assert.equal(parseProposal(call({ text: 'a', scope: 'all' }) + '; print(1)', [flat], []), null)
  assert.throws(() => parseProposal('propose_skill({text: 1})', [flat], []), /JSON object/)
  assert.throws(() => parseProposal(call({ text: 'x', scope: 'here' }), [flat], []), /scope/)
  assert.throws(() => parseProposal(call({ text: flat.text, scope: 'all' }), [flat], []), /already saved/)
  assert.throws(() => parseProposal(call({ text: 'y', scope: 'all', replaces: 'nope' }), [flat], []), /No skill in scope/)
  assert.throws(() => parseProposal(call({ text: 'z', scope: 'all' }), [flat], [{ text: 'z' }]), /already suggested/)
  assert.deepEqual(parseProposal(call({ text: 'Prefer flat bases and chamfers', scope: 'all', replaces: skillRef(flat) }), [flat], []),
    { text: 'Prefer flat bases and chamfers', all: true, replaces: { id: flat.id, revision: flat.revision, text: flat.text } })
})
