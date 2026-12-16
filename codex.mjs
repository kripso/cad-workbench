import { readViews, viewInput } from './cad-views.mjs'
import { storePhotos, removePhotos } from './chat-photos.mjs'
import { eligibleSkills, skillContext, skillReply, skillStore } from './workbench-skills.mjs'
import { bundled, checkRelease } from './codex-release.mjs'
import { cadTool, executeCad } from './cad-tool.mjs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

const instructions = `You are the CAD designer in a private mobile workbench. Respond briefly in plain language.
Use cad_python for all file access and commands. The workspace is the current directory.
Run the CAD CLI with subprocess.run(["uv", "run", "--offline", "--no-sync", "cad", "validate", model_id], check=True) and similarly for render.
Work only on the specified model and its generated outputs. Preserve unrelated work and original imports.
Use build123d solids and the project CADModel and CADFeature API. Use mm. For an edit, run
uv run --offline --no-sync cad validate MODEL and uv run --offline --no-sync cad render MODEL.
Report failures honestly. Do not edit the app, install packages, use network services or modify git.
Inspect the front, top and isometric assembly images supplied with the request or after a render.
After rendering, check the new views against the request for obvious missing features, alignment and clearance issues. Correct and re-render if needed.
Use CAD measurements for exact dimensions and internal geometry. If views are unavailable, say so instead of claiming visual verification.
Use photos as visual references. Never infer exact dimensions from a photo alone.
If the request is a question, answer it without editing. Ask for missing critical dimensions when needed.`

// A preference follows the family across releases, including 6.9 -> 6.10.
// Preserve the provider's ordering and keep distinct, unversioned IDs intact.
export function latestModels(items) {
  const families = new Map()
  for (const item of items) {
    if (item.hidden || (item.inputModalities && !item.inputModalities.includes('image'))) continue
    const id = item.model
    const version = /^gpt-(\d+)(?:\.(\d+))?(-.*)?$/.exec(id)
    const family = version ? 'gpt' + (version[3] || '') : id
    const major = Number(version?.[1] || 0)
    const minor = Number(version?.[2] || 0)
    const current = families.get(family)
    if (!current || major > current.major || (major === current.major && minor > current.minor)) {
      families.set(family, { id, name: item.displayName || id, family, major, minor,
        isDefault: Boolean(current?.isDefault || item.isDefault) })
    } else if (item.isDefault) current.isDefault = true
  }
  return Array.from(families.values(), ({ id, name, family, isDefault }) => ({ id, name, family, isDefault }))
}

// One private workspace, one signed-in Codex account. Only expose CAD actions
// to the browser. OAuth credentials and the JSON-RPC transport stay on the host.
export function createCodex(workspace, home = homedir(), binary = bundled, runCad = executeCad) {
  const directory = path.join(home, '.form-cad')
  const chats = new Map()
  const pending = new Map()
  const active = new Set()
  const changing = new Set()
  let child, ready, login, account, authError, sequence = 0

  function activeThread(threadId) {
    if (threadId) return Array.from(active).find(chat => chat.threadId === threadId)
  }
  let preferences
  let catalog, refreshCatalog = false
  let nextCheck = 0, staged, checking = false, client = binary
  let writes = Promise.resolve()

  async function listModels() {
    const models = []
    let cursor = null
    do {
      const page = await rpc('model/list', { cursor, includeHidden: false })
      models.push(...page.data)
      cursor = page.nextCursor
    } while (cursor)
    return latestModels(models)
  }

  function availableModels() {
    if (!account) return []
    if (!catalog || refreshCatalog) {
      refreshCatalog = false
      const previous = catalog
      catalog = listModels().catch(() => previous ?? [])
    }
    return catalog
  }

  function save(chat) {
    const file = path.join(directory, chat.model + '.json')
    const expired = chat.messages.splice(0, Math.max(0, chat.messages.length - 80))
    const body = JSON.stringify({ threadId: chat.threadId, messages: chat.messages, seenRevision: chat.seenRevision })
    writes = writes.then(async () => {
      await mkdir(directory, { recursive: true, mode: 0o700 })
      await writeFile(file + '.tmp', body, { mode: 0o600 })
      await rename(file + '.tmp', file)
      await removePhotos(directory, expired)
    }).catch(() => { chat.error = 'Could not save chat history.' })
  }

  async function load(model) {
    if (!chats.has(model)) {
      let saved = {}
      try { saved = JSON.parse(await readFile(path.join(directory, model + '.json'), 'utf8')) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      if (!chats.has(model)) chats.set(model, { model, messages: [], ...saved })
    }
    return chats.get(model)
  }

  function send(data) { child.stdin.write(JSON.stringify(data) + '\n') }
  function rpc(method, params) {
    const id = ++sequence
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error('Codex did not respond. Try again.'))
      }, 30000)
      pending.set(id, { resolve, reject, timer })
      send({ method, id, params })
    })
  }
  async function readAccount() {
    const result = await rpc('account/read', { refreshToken: false })
    if (!result.account || account?.email !== result.account.email || account?.plan !== result.account.planType) catalog = null
    preferences = result.account?.email ? skillStore(directory, result.account.email) : null
    account = result.account ? { email: result.account.email || 'Codex account', plan: result.account.planType } : null
  }

  async function handleTool(id, params) {
    const chat = activeThread(params.threadId)
    const session = child
    if (!chat || !chat.threadId || params.threadId !== chat.threadId || params.tool !== cadTool.name
        || (chat.turnId && chat.turnId !== params.turnId) || chat.controller.signal.aborted) {
      send({ id, error: { code: -32602, message: 'No matching CAD turn' } })
      return
    }
    const code = params.arguments?.code
    chat.progress = /render/.test(code) ? 'Rendering preview' : /validate/.test(code) ? 'Checking geometry' : 'Working on the model'
    const result = await runCad(workspace, code, chat.controller.signal)
    if (result.success && !chat.controller.signal.aborted) {
      const snapshot = await readViews(workspace, chat.model, chat.seenRevision)
      if (snapshot && chat === activeThread(params.threadId) && !chat.controller.signal.aborted) {
        chat.progress = 'Inspecting model views'
        // Code mode can discard image items in a tool result. Deliver them
        // as vision input before unblocking the model, scoped to this turn.
        try {
          await rpc('turn/steer', {
            threadId: params.threadId, expectedTurnId: params.turnId,
            input: [{ type: 'text', text: 'Fresh render of ' + chat.model + '. Inspect these views against the original request, then continue.' }, ...viewInput(snapshot)],
          })
          chat.seenRevision = snapshot.revision
        } catch {
          result.contentItems.push({ type: 'inputText', text: 'The render completed but its images were not delivered. Do not claim visual verification.' })
        }
      }
    }
    if (child === session) send({ id, result })
  }

  function onMessage(message) {
    const { method, params, id, result, error } = message
    if (id != null && method === 'item/tool/call') {
      void handleTool(id, params)
      return
    }
    if (id != null && method) {
      send({ id, error: { code: -32601, message: 'Interactive tool unavailable' } })
      return
    }
    if (id != null) {
      const request = pending.get(id)
      if (!request) return
      clearTimeout(request.timer)
      pending.delete(id)
      if (error) request.reject(new Error(error.message))
      else request.resolve(result)
      return
    }
    if (method === 'account/login/completed' && login?.loginId === params.loginId) {
      login = null
      authError = params.success ? null : 'Sign-in did not finish. Request a new code.'
      void readAccount().catch(() => { account = null })
    }
    if (method === 'account/updated') void readAccount().catch(() => { account = null })
    const chat = activeThread(params?.threadId)
    if (!chat) return
    const turnId = params.turnId ?? params.turn?.id
    if (chat.turnId && turnId && turnId !== chat.turnId) return
    const item = params.item
    if (method === 'turn/started') chat.turnId = params.turn.id
    if (method === 'item/started') {
      if (item.type === 'fileChange') chat.progress = 'Editing geometry'
      if (item.type === 'commandExecution') chat.progress = /cad render/.test(item.command) ? 'Rendering preview'
        : /cad validate/.test(item.command) ? 'Checking geometry' : 'Working on the model'
    }
    if (method === 'item/agentMessage/delta') chat.partial = (chat.partial || '') + params.delta
    if (method === 'item/completed' && item.type === 'agentMessage') {
      chat.messages.push(skillReply(item.text, chat.skills))
      chat.partial = ''
      save(chat)
    }
    if (method === 'turn/completed') {
      chat.controller.abort()
      if (params.turn.status === 'failed') chat.error = params.turn.error?.message || 'Codex could not finish.'
      if (params.turn.status === 'interrupted') chat.messages.push({ role: 'assistant', text: 'Stopped.' })
      chat.partial = ''
      active.delete(chat)
      save(chat)
    }
  }

  function updateWhenIdle() {
    if (changing.size || active.size || login || pending.size || checking) return
    if (staged && child) {
      // Only switch between turns. Existing threads resume on demand.
      client = staged
      staged = null
      child.kill()
      child = ready = catalog = null
      for (const chat of chats.values()) chat.loaded = false
    }
    if (Date.now() < nextCheck) return
    // One daily maintenance cycle, on the first idle status request after it is due.
    nextCheck = Date.now() + 24 * 60 * 60 * 1000
    refreshCatalog = true
    if (binary !== bundled) return
    checking = true
    void checkRelease(home, client).then(candidate => {
      if (candidate !== client) staged = candidate
    }).catch(() => {
      console.warn('Codex update check failed. Keeping the current client.')
    }).finally(() => { checking = false })
  }

  async function start() {
    const processHandle = spawn(client, ['app-server'], {
      cwd: workspace, stdio: ['pipe', 'pipe', 'ignore'],
      env: { ...process.env, HOME: home, UV_CACHE_DIR: '/tmp/uv-cache', UV_NO_SYNC: '1', UV_OFFLINE: '1' },
    })
    child = processHandle
    const closed = () => {
      if (child !== processHandle) return
      ready = child = account = login = preferences = null
      for (const chat of active) {
        chat.controller.abort()
        chat.error = 'Codex disconnected. Please retry.'
      }
      active.clear()
      for (const chat of chats.values()) chat.loaded = false
      for (const request of pending.values()) {
        clearTimeout(request.timer)
        request.reject(new Error('Codex is unavailable.'))
      }
      pending.clear()
    }
    processHandle.on('error', closed).on('exit', closed)
    processHandle.stdin.on('error', closed)
    createInterface({ input: processHandle.stdout }).on('line', line => {
      if (child !== processHandle) return
      try { onMessage(JSON.parse(line)) } catch { console.warn('Unexpected Codex message') }
    })
    await rpc('initialize', { capabilities: { experimentalApi: true }, clientInfo: { name: 'form_cad', title: 'Form CAD', version: '1.0.0' } })
    send({ method: 'initialized' })
    await readAccount()
  }

  async function run(chat, text, context, codexModel, skills, photos, selection) {
    if (!account) throw new Error('Sign in to Codex first.')
    if (active.has(chat)) throw new Error('Codex is already working on this model.')
    chat.skills = eligibleSkills(skills, chat.model)
    if (!Array.isArray(selection) || selection.length > 200 ||
        selection.some(label => typeof label !== 'string' || label.length > 300)) throw new Error('Check the selected geometry.')
    const message = { role: 'user', text, selection, photos: await storePhotos(directory, photos) }
    active.add(chat)
    chat.progress = 'Preparing model'
    chat.error = chat.partial = ''
    chat.turnId = null
    const previousThread = chat.threadId
    chat.controller = new AbortController()
    try {
      if (!chat.loaded) {
        const options = { model: codexModel, cwd: workspace, sandbox: 'workspace-write', approvalPolicy: 'never', developerInstructions: instructions }
        const { thread } = chat.threadId
          ? await rpc('thread/resume', { ...options, threadId: chat.threadId })
          : await rpc('thread/start', { ...options, environments: [], dynamicTools: [cadTool] })
        chat.threadId = thread.id
        chat.loaded = true
      }
      const input = [{ type: 'text', text: 'Model ID: ' + chat.model + '\n' + context + '\n' + skillContext(chat.skills) + '\nUser request: ' + (text || 'Inspect the attached reference photos and ask what I want to do before editing.') }]
      const snapshot = await readViews(workspace, chat.model, chat.seenRevision)
      if (snapshot) input.push(...viewInput(snapshot))
      for (const url of photos) input.push({ type: 'image', url })
      chat.messages.push(message)
      chat.progress = 'Thinking'
      const { turn } = await rpc('turn/start', { threadId: chat.threadId, model: codexModel, environments: [], input })
      chat.turnId = turn.id
      if (snapshot) chat.seenRevision = snapshot.revision
      save(chat)
    } catch (error) {
      await removePhotos(directory, [message])
      if (chat.messages.at(-1) === message) chat.messages.pop()
      // Codex cannot resume an empty thread after its first turn failed.
      chat.threadId = previousThread
      chat.loaded = false
      active.delete(chat)
      throw error
    }
  }

  async function action({ action, model, text, context, codexModel, codexFamily, skill, photos = [], selection = [] }) {
    if (typeof model !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(model) || model.length > 120) throw new Error('Select a model.')
    if (action === 'status') updateWhenIdle()
    ready ??= start().catch(async error => {
      child?.kill()
      if (client !== bundled) {
        client = bundled
        for (const chat of chats.values()) chat.loaded = false
        return start()
      }
      throw error
    }).catch(error => { ready = null; throw error })
    await ready
    const chat = await load(model)
    if (action !== 'status') {
      // Only serialize operations on the same project. Account and skill
      // changes share a lock because they affect the whole workbench.
      const key = ['send', 'stop', 'clear'].includes(action) ? chat : 'account'
      if (changing.has(key) || changing.has('account') || (key === 'account' && changing.size)) {
        throw new Error('Please wait a moment.')
      }
      changing.add(key)
      try {
        if (action === 'login' && !account && !login) {
          authError = null
          login = await rpc('account/login/start', { type: 'chatgptDeviceCode' })
        } else if (action === 'cancelLogin' && login) {
          const { loginId } = login
          login = null
          await rpc('account/login/cancel', { loginId })
        } else if (action === 'logout' && !active.size) {
          await rpc('account/logout', {})
          account = login = authError = catalog = preferences = null
        } else if (action === 'saveSkill' || action === 'deleteSkill') {
          if (!preferences) throw new Error('Sign in with ChatGPT to manage personal skills.')
          await preferences.change(action, skill, model)
        } else if (action === 'send') {
          if (typeof text !== 'string' || (!text.trim() && !photos?.length) || text.length > 8000 || typeof context !== 'string' || context.length > 50000) throw new Error('Enter a modeling request.')
          const models = await availableModels()
          if (!models.length) throw new Error('No current Codex models available. Reconnect or try again shortly.')
          const selected = codexFamily ? models.find(item => item.family === codexFamily)
            : codexModel ? models.find(item => item.id === codexModel)
            : models.find(item => item.isDefault) || models[0]
          if (!selected) throw new Error('That Codex model is unavailable. Choose another model.')
          await run(chat, text.trim(), context, selected.id, await preferences?.read() ?? [], photos, selection)
        } else if (action === 'stop' && active.has(chat) && chat.turnId) {
          chat.controller.abort()
          await rpc('turn/interrupt', { threadId: chat.threadId, turnId: chat.turnId })
        } else if (action === 'clear' && !active.has(chat)) {
          chat.threadId = null
          chat.seenRevision = null
          chat.loaded = false
          await removePhotos(directory, chat.messages)
          chat.messages = []
          chat.error = chat.partial = ''
          save(chat)
        }
      } finally { changing.delete(key) }
    }
    return { model, account, authError, skills: await preferences?.read() ?? null, codexModels: await availableModels(), login: login && { code: login.userCode, url: login.verificationUrl },
      runningModels: Array.from(active, job => job.model), progress: active.has(chat) ? chat.progress : null,
      messages: chat.messages.slice(-60), partial: chat.partial?.split('[[skills:')[0], error: chat.error }
  }

  return { action, close: () => {
    for (const chat of active) chat.controller.abort()
    child?.kill()
    return writes
  } }
}
