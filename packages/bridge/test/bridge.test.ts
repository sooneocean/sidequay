import type { AddressInfo } from 'node:net'
import type { Server } from 'node:http'
import { request } from 'node:http'
import { fileURLToPath } from 'node:url'
import { HttpAgent } from '@ag-ui/client'
import { EventSchema } from '@ag-ui/core/schemas'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AgentUnavailableError, findOnPath, type AgentSpec } from '../src/agents.ts'
import { Bridge, listen } from '../src/server.ts'

const ORIGIN = 'https://dock.example'
const TOKEN = 'test-token'
const fake = (id = 'fake', env: Record<string, string> = {}): AgentSpec => ({
  id,
  name: 'Fake',
  askMode: 'default',
  loginHint: 'Sign in first.',
  launch: () => ({ command: process.execPath, args: [fileURLToPath(new URL('./fake-agent.mjs', import.meta.url))], env }),
})

let bridge: Bridge | undefined
let server: Server | undefined
let base = ''
async function start(agents: AgentSpec[] = [fake()], cancelGraceMs?: number) {
  bridge = new Bridge({ token: TOKEN, cwd: process.cwd(), origins: [ORIGIN], agents, ...(cancelGraceMs ? { cancelGraceMs } : {}) })
  server = await listen(bridge, 0)
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
afterEach(async () => {
  vi.restoreAllMocks()
  bridge?.close()
  server?.closeAllConnections()
  await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)))
  bridge = server = undefined
})

type Ev = Record<string, any>
const auth = { authorization: `Bearer ${TOKEN}`, origin: ORIGIN }
let runs = 0
const api = (path: string, init: RequestInit = {}) => fetch(base + path, { ...init, headers: { ...auth, ...(init.headers as Record<string, string>) } })
const post = (body: object, agent = 'fake', signal?: AbortSignal) =>
  api(`/v1/agents/${agent}/runs`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}) })
const input = (text: string | null, extra: object = {}) => ({
  threadId: 't',
  runId: `r${++runs}`,
  messages: text === null ? [] : [{ id: `u${runs}`, role: 'user', content: text }],
  tools: [],
  context: [],
  ...extra,
})
/** Reads a stream to its end and checks every event against the official AG-UI schema. */
async function read(res: Response): Promise<Ev[]> {
  expect(res.status).toBe(200)
  const events = (await res.text()).split('\n\n').flatMap((block) => /^data: (.*)$/m.exec(block)?.[1] ?? []).map((line) => JSON.parse(line) as Ev)
  for (const event of events) expect(EventSchema.safeParse(event).error, JSON.stringify(event)).toBeUndefined()
  return events
}
const say = async (text: string, agent?: string) => read(await post(input(text), agent))
const textOf = (events: Ev[]) => events.filter((e) => e.type === 'TEXT_MESSAGE_CONTENT').map((e) => e.delta).join('')
const interruptOf = (events: Ev[]) => events.at(-1)!.outcome.interrupts[0]
const answer = (interrupt: Ev, optionId: string) => post(input(null, { resume: [{ interruptId: interrupt.id, status: 'resolved', payload: { optionId } }] }))
const threadState = async () => ((await (await api('/v1/info')).json()) as Ev).threads[0]?.state

describe('a turn', () => {
  it('streams text, reasoning, plan and tools as AG-UI', async () => {
    await start()
    const events = await say('hello')
    expect(events.map((e) => e.type)).toEqual([
      'RUN_STARTED', 'REASONING_START', 'REASONING_MESSAGE_START', 'REASONING_MESSAGE_CONTENT', 'REASONING_MESSAGE_END', 'REASONING_END', 'ACTIVITY_SNAPSHOT',
      'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END', 'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END', 'TOOL_CALL_RESULT',
      'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END', 'RUN_FINISHED',
    ])
    expect(events[0]!.input.messages[0].content).toBe('hello')
    expect(events.find((e) => e.type === 'TOOL_CALL_RESULT')).toMatchObject({ content: 'contents', metadata: { status: 'completed' } })
    expect(events.at(-1)!.outcome).toEqual({ type: 'success' })
  })

  it('works with the official AG-UI client, which also verifies the event order, through an approval', async () => {
    await start()
    const agent = new HttpAgent({ url: `${base}/v1/agents/fake/runs`, headers: auth, threadId: 'official' })
    agent.addMessage({ id: 'u', role: 'user', content: 'ask' })
    let interrupts: Ev[] = []
    await agent.runAgent({}, { onRunFinishedEvent: ({ event }) => void (interrupts = (event as Ev).outcome.interrupts ?? []) })
    expect(interrupts).toHaveLength(1)
    await agent.runAgent({ resume: [{ interruptId: interrupts[0]!.id, status: 'resolved', payload: { optionId: 'yes' } }] })
    expect(agent.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'allowed' })
  })

  it('always puts the agent into the mode that asks, whatever its own settings say', async () => {
    await start()
    expect(textOf(await say('mode'))).toBe('default')
  })

  it('does not start an agent that has no such mode', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await start([fake('fake', { FAKE_MODES: 'auto,yolo' })])
    expect((await say('mode')).at(-1)).toMatchObject({ type: 'RUN_ERROR', message: expect.stringContaining('no mode that asks') })
  })

  it('explains how to sign in', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await start([fake('fake', { FAKE_AUTH: '1' })])
    expect((await say('hello')).at(-1)).toMatchObject({ type: 'RUN_ERROR', message: expect.stringContaining('Sign in first.') })
  })

  it('reports an early stop as an error, not as success', async () => {
    await start()
    expect((await say('refuse')).at(-1)).toMatchObject({ type: 'RUN_ERROR', code: 'refusal' })
  })

  it('shows output that arrives after a turn with the next run', async () => {
    await start()
    await say('background')
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(textOf(await say('mode'))).toBe('late newsdefault')
  })

  it('does not pass on account details from vendor messages', async () => {
    await start()
    expect(JSON.stringify(await say('vendor'))).not.toContain('someone@example.com')
  })
})

describe('approvals', () => {
  it('ends the run with the change to review and continues the same turn after the answer', async () => {
    await start()
    const first = await say('ask')
    expect(interruptOf(first)).toMatchObject({ message: 'Write a.txt', toolCallId: 'a', metadata: { input: { file: 'a' }, diffs: [{ path: '/w/a.txt', oldText: null, newText: 'a' }] } })
    expect(first.find((e) => e.type === 'TOOL_CALL_ARGS')!.delta).toBe('{"file":"a"}')
    expect(await threadState()).toBe('waiting')
    const second = await read(await answer(interruptOf(first), 'yes'))
    expect(textOf(second)).toBe('allowed')
    expect(second.find((e) => e.type === 'TOOL_CALL_RESULT')!.metadata.status).toBe('completed')
  })

  it('passes on a rejection', async () => {
    await start()
    expect(textOf(await read(await answer(interruptOf(await say('ask')), 'no')))).toBe('rejected')
  })

  it('asks one at a time when the agent wants two at once', async () => {
    await start()
    const second = await read(await answer(interruptOf(await say('ask two')), 'yes'))
    expect(interruptOf(second).toolCallId).toBe('b')
    expect(textOf(await read(await answer(interruptOf(second), 'no')))).toBe('allowed rejected')
  })

  it('refuses new messages, unknown options and stale or repeated answers', async () => {
    await start()
    const interrupt = interruptOf(await say('ask'))
    expect((await post(input('hello'))).status).toBe(409)
    expect((await answer(interrupt, 'root')).status).toBe(400)
    expect((await answer({ id: 'other' }, 'yes')).status).toBe(409)
    expect(await threadState()).toBe('waiting')
    await read(await answer(interrupt, 'yes'))
    expect((await answer(interrupt, 'yes')).status).toBe(409)
  })
})

describe('connections and stopping', () => {
  it('keeps working when the page leaves, and replays from any position', async () => {
    await start()
    const leave = new AbortController()
    const res = await post(input('slow'), 'fake', leave.signal)
    await res.body!.getReader().read()
    leave.abort()
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(await threadState()).toBe('running')
    expect((await post(input('hello'))).status).toBe(409)
    const replay = api('/v1/threads/t/events')
    expect((await api('/v1/threads/t/cancel', { method: 'POST' })).status).toBe(200)
    const all = await read(await replay)
    expect(all[0]!.type).toBe('RUN_STARTED')
    expect(all.at(-1)!.outcome).toEqual({ type: 'cancelled' })
    expect(await read(await api(`/v1/threads/t/events?after=${all.length - 1}`))).toEqual([all.at(-1)])
  })

  it('stops while an approval is waiting, without approving it', async () => {
    await start()
    const interrupt = interruptOf(await say('ask'))
    await api('/v1/threads/t/cancel', { method: 'POST' })
    const events = await read(await api('/v1/threads/t/events'))
    expect(events.at(-1)!.outcome).toEqual({ type: 'cancelled' })
    expect(textOf(events)).toBe('cancelled')
    expect((await answer(interrupt, 'yes')).status).toBe(409)
  })

  it('ends an agent that ignores the stop request, then starts a fresh one', async () => {
    await start([fake()], 150)
    const running = post(input('stubborn'))
    await vi.waitFor(async () => expect(await threadState()).toBe('running'))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await api('/v1/threads/t/cancel', { method: 'POST' })
    expect((await read(await running)).at(-1)!.outcome).toEqual({ type: 'cancelled' })
    expect(textOf(await say('mode'))).toBe('default')
  })

  it('reports a crash, also while an approval waits, and recovers with the next message', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await start()
    expect((await say('crash')).at(-1)).toMatchObject({ type: 'RUN_ERROR', message: expect.stringContaining('exit code 3') })
    const interrupt = interruptOf(await say('crash while asking'))
    await vi.waitFor(async () => expect(await threadState()).toBe('idle'))
    expect((await read(await api('/v1/threads/t/events'))).at(-1)!.type).toBe('RUN_ERROR')
    expect((await answer(interrupt, 'yes')).status).toBe(409)
    expect(textOf(await say('mode'))).toBe('default')
  })

  it('waits for the exit when the connection closes first, and ends an agent that hangs', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await start()
    expect((await say('close, then crash')).at(-1)).toMatchObject({ type: 'RUN_ERROR', message: expect.stringContaining('exit code 4') })
    expect((await say('close and hang')).at(-1)).toMatchObject({ type: 'RUN_ERROR', message: expect.stringContaining('SIGTERM') })
    expect(textOf(await say('mode'))).toBe('default')
  })

  it('runs two agents side by side and forgets a closed conversation', async () => {
    await start([fake('one'), fake('two')])
    const [a, b] = await Promise.all([
      post({ ...input('hello'), threadId: 'a' }, 'one').then(read),
      post({ ...input('hello'), threadId: 'b' }, 'two').then(read),
    ])
    expect(textOf(a)).toBe('HelloBye')
    expect(textOf(b)).toBe('HelloBye')
    expect((await post({ ...input('hello'), threadId: 'a' }, 'two')).status).toBe(409)
    expect((await api('/v1/threads/a', { method: 'DELETE' })).status).toBe(200)
    expect((await api('/v1/threads/a/events')).status).toBe(404)
  })
})

describe('access', () => {
  it('needs the token', async () => {
    await start()
    expect((await fetch(`${base}/v1/info`)).status).toBe(401)
    expect((await fetch(`${base}/v1/info`, { headers: { authorization: 'Bearer wrong' } })).status).toBe(401)
    expect((await api('/v1/info')).status).toBe(200)
  })

  it('answers only the configured page, even with the right token', async () => {
    await start()
    const preflight = await fetch(`${base}/v1/info`, { method: 'OPTIONS', headers: { origin: ORIGIN } })
    expect(preflight.headers.get('access-control-allow-origin')).toBe(ORIGIN)
    for (const origin of ['https://evil.example', 'null', `${ORIGIN}.evil.example`, 'http://dock.example']) {
      const res = await fetch(`${base}/v1/info`, { headers: { ...auth, origin } })
      expect(res.status).toBe(403)
      expect(res.headers.get('access-control-allow-origin')).toBeNull()
    }
  })

  it('refuses a rebound host name', async () => {
    await start()
    const status = await new Promise((resolve) => request(`${base}/v1/info`, { headers: { ...auth, host: 'evil.example' } }, (res) => resolve(res.statusCode)).end())
    expect(status).toBe(403)
  })

  it('refuses bodies that are not JSON, not AG-UI or too large', async () => {
    await start()
    expect((await api('/v1/agents/fake/runs', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' })).status).toBe(415)
    expect((await post({ nope: 1 })).status).toBe(400)
    expect((await post({ ...input('x'), threadId: '../x' })).status).toBe(400)
    expect((await post(input('x'.repeat(1_100_000)))).status).toBe(413)
    expect((await post(input('x'), 'nobody')).status).toBe(404)
  })

  it('lists agents that are not installed with the reason', async () => {
    await start([{ ...fake(), launch: () => { throw new AgentUnavailableError('Install it first.') } }])
    expect(((await (await api('/v1/info')).json()) as Ev).agents[0]).toEqual({ id: 'fake', name: 'Fake', available: false, reason: 'Install it first.' })
    expect(findOnPath('surely-not-a-command')).toBeUndefined()
  })
})
