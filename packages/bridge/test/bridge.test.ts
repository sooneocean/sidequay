import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { request, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { AgentUnavailableError, builtinAgents, claudeSettings, findOnPath, type AgentSpec } from '../src/agents.ts'
import { Bridge } from '../src/server.ts'
import { stateFromHook } from '../src/session.ts'

const ORIGIN = 'https://dock.example'
const TOKEN = 'test-token'
const script = fileURLToPath(new URL('./fake-agent.mjs', import.meta.url))
const fake = (id = 'fake'): AgentSpec => ({
  id,
  name: 'Fake',
  launch: ({ url }) => ({ command: '/usr/bin/env', args: [`HOOK_URL=${url}`, process.execPath, script] }),
})

let bridge: Bridge
let server: Server
let base = ''
let cwd = ''
const pages: Page[] = []
beforeEach(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), 'sidequay-')))
})
async function start(agents: AgentSpec[] = [fake()]) {
  bridge = new Bridge({ token: TOKEN, cwd, origins: [ORIGIN], agents })
  server = await bridge.listen(0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
afterEach(async () => {
  vi.restoreAllMocks()
  for (const page of pages.splice(0)) page.socket.terminate()
  bridge?.close()
  server?.closeAllConnections()
  await new Promise((resolve) => (server?.listening ? server.close(resolve) : resolve(null)))
  rmSync(cwd, { recursive: true, force: true })
})

const auth = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }
const api = (path: string, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { ...auth, ...(init.headers as Record<string, string>) } })
const post = (path: string, body: unknown, headers: Record<string, string> = {}) => api(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const open = async (agentId = 'fake') => ((await (await post('/v1/sessions', { agentId, cols: 80, rows: 24 })).json()) as { id: string }).id
const info = async () => (await (await api('/v1/info')).json()) as { sessions: Array<{ id: string; state: string }>; agents: Array<Record<string, unknown>>; protocol: number }

interface Page {
  socket: WebSocket
  output: string
  messages: Array<Record<string, unknown>>
  closed: number | null
}
function connect(id: string, { token = TOKEN, origin = ORIGIN, host }: { token?: string; origin?: string; host?: string } = {}): Page {
  const socket = new WebSocket(`${base.replace('http', 'ws')}/v1/sessions/${id}`, ['sidequay', `token.${token}`], { origin, ...(host ? { headers: { host } } : {}) })
  const page: Page = { socket, output: '', messages: [], closed: null }
  socket.on('message', (data, binary) => (binary ? (page.output += data.toString()) : page.messages.push(JSON.parse(data.toString()))))
  socket.on('close', (code) => (page.closed = code))
  socket.on('error', (err) => page.messages.push({ error: err.message }))
  pages.push(page)
  return page
}
const until = (check: () => unknown) => vi.waitFor(async () => expect(await check()).toBeTruthy(), { timeout: 8000, interval: 20 })
const shows = (page: Page, text: string | RegExp) => until(() => (typeof text === 'string' ? page.output.includes(text) : text.test(page.output)))
const type = (page: Page, line: string) => page.socket.send(Buffer.from(`${line}\r`))
const stateOf = (page: Page) => page.messages.findLast((m) => m.type === 'state')?.state
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

describe('a session', () => {
  it('runs the program in a real terminal of the given size, in the project folder', async () => {
    await start()
    const page = connect(await open())
    await shows(page, `80x24 ${cwd}`)
    type(page, '你好 there')
    await shows(page, 'you said: 你好 there')
    page.socket.send(JSON.stringify({ type: 'resize', cols: 100, rows: 30 }))
    await shows(page, 'size 100x30')
  })

  it('ignores nonsense from the page', async () => {
    await start()
    const page = connect(await open())
    await shows(page, 'ready')
    for (const bad of ['{', 'null', '{"type":"resize"}', '{"type":"resize","cols":1e9,"rows":10}', '{"type":"resize","cols":0,"rows":-1}']) page.socket.send(bad)
    type(page, 'still here')
    await shows(page, 'you said: still here')
    expect(page.output).not.toContain('size ')
  })

  it('keeps working without a page, and shows a later page the same screen with its colours', async () => {
    await start()
    const id = await open()
    const first = connect(id)
    await shows(first, 'ready')
    type(first, 'later')
    first.socket.close()
    await until(() => first.closed)
    await new Promise((resolve) => setTimeout(resolve, 500))
    const second = connect(id)
    await shows(second, 'done later')
    expect(second.messages[0]).toEqual({ type: 'screen', cols: 80, rows: 24 })
    expect(second.output).toContain('\x1b[32mready')
    expect(second.output.match(/done later/g)).toHaveLength(1)
  })

  it('keeps what has scrolled away', async () => {
    await start()
    const id = await open()
    const first = connect(id)
    await shows(first, 'ready')
    type(first, 'lines 200')
    await shows(first, 'line 200\r\n')
    const second = connect(id)
    await shows(second, 'line 200')
    expect(second.output).toMatch(/line 1\r?\n/)
  })

  it('moves to the newest page', async () => {
    await start()
    const id = await open()
    const first = connect(id)
    await shows(first, 'ready')
    const second = connect(id)
    await until(() => first.closed === 4001)
    type(second, 'mine')
    await shows(second, 'you said: mine')
  })

  it('answers the questions a program asks its terminal while no page is there', async () => {
    await start()
    const id = await open()
    const first = connect(id)
    await shows(first, 'ready')
    first.socket.send(Buffer.from('cursor\r'), () => first.socket.terminate())
    await new Promise((resolve) => setTimeout(resolve, 500))
    const second = connect(id)
    await shows(second, 'cursor answered')
  })

  it('reports the exit code and keeps the last screen', async () => {
    await start()
    const page = connect(await open())
    await shows(page, 'ready')
    type(page, 'exit 3')
    await until(() => stateOf(page) === 'exited')
    expect(page.messages.at(-1)).toEqual({ type: 'state', state: 'exited', exitCode: 3 })
    expect((await info()).sessions[0]!.state).toBe('exited')
  })

  it('ends the program and everything it started, even if they resist', async () => {
    await start()
    const id = await open()
    const page = connect(id)
    await shows(page, 'ready')
    type(page, 'child')
    await shows(page, /child \d+\r\n/)
    const pid = Number(/child (\d+)\r\n/.exec(page.output)![1])
    type(page, 'stubborn')
    await shows(page, 'will ignore')
    expect(alive(pid)).toBe(true)
    expect((await api(`/v1/sessions/${id}`, { method: 'DELETE' })).status).toBe(204)
    await until(() => page.closed === 4404)
    await until(() => !alive(pid))
    expect((await info()).sessions).toEqual([])
  })

  it('does not make the agent believe it runs inside another one', async () => {
    process.env.CLAUDECODE = '1'
    try {
      await start()
      const page = connect(await open())
      await shows(page, 'ready')
      type(page, 'env CLAUDECODE')
      await shows(page, 'CLAUDECODE=(unset)')
    } finally {
      delete process.env.CLAUDECODE
    }
  })

  it('limits how many run at once and refuses senseless sizes and unknown agents', async () => {
    await start()
    expect((await post('/v1/sessions', { agentId: 'fake', cols: 0, rows: 24 })).status).toBe(400)
    expect((await post('/v1/sessions', { agentId: 'nope', cols: 80, rows: 24 })).status).toBe(404)
    for (let i = 0; i < 8; i++) await open()
    expect((await post('/v1/sessions', { agentId: 'fake', cols: 80, rows: 24 })).status).toBe(429)
  })

  it('says when a program is not installed', async () => {
    const missing: AgentSpec = { ...fake('missing'), launch: () => { throw new AgentUnavailableError('Install it first.') } }
    await start([missing])
    expect((await info()).agents).toEqual([{ id: 'missing', name: 'Fake', available: false, reason: 'Install it first.' }])
    const res = await post('/v1/sessions', { agentId: 'missing', cols: 80, rows: 24 })
    expect([res.status, ((await res.json()) as { message: string }).message]).toEqual([409, 'Install it first.'])
  })
})

describe('status', () => {
  it('follows the hooks through an approval that is answered in the terminal', async () => {
    await start()
    const page = connect(await open())
    await shows(page, 'ready')
    type(page, 'write hello.txt')
    await until(() => stateOf(page) === 'waiting')
    type(page, 'y')
    await until(() => stateOf(page) === 'idle')
    expect(page.messages.filter((m) => m.type === 'state').map((m) => m.state)).toEqual(['open', 'working', 'waiting', 'idle'])
  })

  it('takes reports only with the secret of a session, and never answers with a decision', async () => {
    await start()
    const page = connect(await open())
    await shows(page, 'ready')
    type(page, 'env SIDEQUAY_HOOK_SECRET')
    await shows(page, /SIDEQUAY_HOOK_SECRET=[\w-]{32}\r\n/)
    const secret = /SIDEQUAY_HOOK_SECRET=([\w-]{32})/.exec(page.output)![1]!
    const report = (token: string, agent = 'fake') =>
      fetch(`${base}/v1/hooks/${agent}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: '{"hook_event_name":"PermissionRequest"}' })
    expect((await report('wrong')).status).toBe(401)
    expect((await report(TOKEN)).status).toBe(401)
    expect((await report(secret, 'other')).status).toBe(401)
    const res = await report(secret)
    expect([res.status, await res.text()]).toEqual([204, ''])
    // The agent knows this secret, so it must not open anything else
    expect((await fetch(`${base}/v1/info`, { headers: { authorization: `Bearer ${secret}` } })).status).toBe(401)
  })

  it('understands the events it subscribes to', () => {
    const { hooks } = JSON.parse(claudeSettings({ url: 'http://127.0.0.1:1/x', secretEnv: 'S' })) as { hooks: Record<string, unknown> }
    for (const event of Object.keys(hooks)) expect(stateFromHook({ hook_event_name: event, notification_type: 'permission_prompt' }), event).not.toBeNull()
    expect(stateFromHook({ hook_event_name: 'Notification', notification_type: 'idle_prompt' })).toBeNull()
    expect(stateFromHook(null)).toBeNull()
  })
})

describe('changes', () => {
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, stdio: 'pipe' })
  const read = async () => (await (await api('/v1/changes')).json()) as { git: boolean; truncated: boolean; files: Array<{ path: string; status: string; patch: string | null }> }

  it('says so outside a repository', async () => {
    await start()
    expect(await read()).toEqual({ git: false, files: [], truncated: false })
  })

  it('works before the first commit', async () => {
    git('init', '-q')
    writeFileSync(join(cwd, 'staged.txt'), 'a\n')
    git('add', '.')
    await start()
    expect(await read()).toEqual({ git: true, truncated: false, files: [{ path: 'staged.txt', status: 'added', patch: '@@ -0,0 +1 @@\n+a' }] })
  })

  it('lists edits, deletions and new files, and does not follow links or show binary files', async () => {
    git('init', '-q')
    writeFileSync(join(cwd, 'edit 我.txt'), 'one\ntwo\n')
    writeFileSync(join(cwd, 'gone.txt'), 'x\n')
    writeFileSync(join(cwd, '.gitignore'), 'secret.env\n')
    git('add', '.')
    git('commit', '-qm', 'base')
    writeFileSync(join(cwd, 'edit 我.txt'), 'one\n2\n')
    rmSync(join(cwd, 'gone.txt'))
    writeFileSync(join(cwd, 'secret.env'), 'KEY=1\n')
    writeFileSync(join(cwd, 'new.txt'), 'hi\nthere\n')
    writeFileSync(join(cwd, 'new.bin'), Buffer.from([1, 0, 2]))
    symlinkSync('/etc/hosts', join(cwd, 'link'))
    await start()
    const { files } = await read()
    expect(Object.fromEntries(files.map(({ path, status, patch }) => [path, [status, patch]]))).toEqual({
      'edit 我.txt': ['modified', '@@ -1,2 +1,2 @@\n one\n-two\n+2'],
      'gone.txt': ['deleted', '@@ -1 +0,0 @@\n-x'],
      'new.txt': ['untracked', '@@ -0,0 +1,2 @@\n+hi\n+there'],
      'new.bin': ['untracked', null],
      link: ['untracked', null],
    })
  })
})

describe('access', () => {
  it('needs the token', async () => {
    await start()
    for (const authorization of ['', 'Bearer wrong']) expect((await api('/v1/info', { headers: { authorization } })).status).toBe(401)
    const page = connect(await open(), { token: 'wrong' })
    await until(() => page.closed)
    expect(page.messages[0]!.error).toContain('401')
  })

  it('answers only the configured page, even with the right token', async () => {
    await start()
    const id = await open()
    for (const origin of ['https://evil.example', 'http://dock.example', 'https://dock.example.evil.example', 'null']) {
      const res = await api('/v1/info', { headers: { origin } })
      expect([res.status, res.headers.get('access-control-allow-origin')]).toEqual([403, null])
      const page = connect(id, { origin })
      await until(() => page.closed)
      expect(page.messages[0]!.error).toContain('403')
    }
    const preflight = await fetch(`${base}/v1/info`, { method: 'OPTIONS', headers: { origin: ORIGIN } })
    expect([preflight.status, preflight.headers.get('access-control-allow-origin')]).toEqual([204, ORIGIN])
  })

  it('refuses a rebound host name', async () => {
    await start()
    const id = await open()
    const status = await new Promise((resolve) => request(`${base}/v1/info`, { headers: { ...auth, host: 'evil.example' } }, (res) => resolve(res.statusCode)).end())
    expect(status).toBe(403)
    const page = connect(id, { host: 'evil.example' })
    await until(() => page.closed)
    expect(page.messages[0]!.error).toContain('403')
  })

  it('refuses bodies that are not JSON or too large', async () => {
    await start()
    expect((await post('/v1/sessions', {}, { 'content-type': 'text/plain' })).status).toBe(415)
    expect((await api('/v1/sessions', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{' })).status).toBe(400)
    expect((await post('/v1/sessions', 'x'.repeat(1_100_000))).status).toBe(413)
  })

  it('knows no other endpoints', async () => {
    await start()
    expect((await api('/v1/nope')).status).toBe(404)
    expect((await api('/v1/sessions/nope', { method: 'DELETE' })).status).toBe(404)
    const page = connect('nope')
    await until(() => page.closed)
    expect(page.messages[0]!.error).toContain('404')
  })
})

it('starts Claude Code in its asking mode and finds programs only when they can run', () => {
  const claude = builtinAgents.find(({ id }) => id === 'claude')!
  if (findOnPath('claude')) expect(claude.launch({ url: 'http://127.0.0.1:1', secretEnv: 'S' }).args.slice(0, 2)).toEqual(['--permission-mode', 'default'])
  expect(findOnPath('sh', '/nope:/bin')).toBe('/bin/sh')
  expect(findOnPath('surely-not-installed')).toBeUndefined()
})
