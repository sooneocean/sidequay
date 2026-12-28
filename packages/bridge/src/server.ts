import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import { AgentUnavailableError, builtinAgents, type AgentSpec } from './agents.ts'
import { type Changes, readChanges } from './changes.ts'
import { isSize, Session, stateFromHook } from './session.ts'
import { PROTOCOL, VERSION } from './version.ts'

export interface BridgeOptions {
  token: string
  cwd: string
  /** Exact origins of the pages that may talk to the bridge. */
  origins: readonly string[]
  agents?: readonly AgentSpec[]
}

interface Reply {
  status: number
  body?: unknown
}

class RequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const MAX_BODY = 1_000_000
/** Hook reports include what a tool returned. */
const MAX_HOOK_BODY = 50_000_000
const MAX_SESSIONS = 8
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/
/** Browsers cannot send headers with a WebSocket, but they can offer subprotocols. Unlike the URL, those are not logged. */
const WS_PROTOCOL = 'sidequay'
const WS_TOKEN = 'token.'

const digest = (text: string) => createHash('sha256').update(text).digest()
const same = (given: string, expected: Buffer) => timingSafeEqual(digest(given), expected)
const bearer = (req: IncomingMessage) => /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''

export class Bridge {
  private readonly sessions = new Map<string, Session>()
  private readonly agents: readonly AgentSpec[]
  private readonly tokenDigest: Buffer
  private readonly options: BridgeOptions
  private readonly sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_BODY, handleProtocols: () => WS_PROTOCOL })
  private reading: Promise<Changes> | null = null

  constructor(options: BridgeOptions) {
    this.options = options
    this.agents = options.agents ?? builtinAgents
    this.tokenDigest = digest(options.token)
  }

  /** Serves the bridge on the loopback interface only. */
  async listen(port: number): Promise<Server> {
    const server = createServer(async (req, res) => {
      const { status, body } = await this.answer(req).catch((err: unknown): Reply => {
        if (err instanceof RequestError) return { status: err.status, body: { code: err.code, message: err.message } }
        console.error(err)
        return { status: 500, body: { code: 'internal', message: 'The bridge hit an unexpected error. See its terminal.' } }
      })
      const { origin } = req.headers
      if (origin !== undefined && this.options.origins.includes(origin)) {
        res.setHeader('access-control-allow-origin', origin)
        res.setHeader('access-control-allow-headers', 'authorization, content-type')
        res.setHeader('access-control-allow-methods', 'GET, POST, DELETE')
        res.setHeader('access-control-allow-private-network', 'true')
        res.setHeader('access-control-max-age', '600')
      }
      res.setHeader('vary', 'Origin')
      res.setHeader('cache-control', 'no-store')
      // A refused body may still be on its way; it must not be taken for the next request
      if (!req.complete) res.setHeader('connection', 'close')
      if (body === undefined) return void res.writeHead(status).end()
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
    })
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', resolve)
    })
    return server
  }

  close(): void {
    for (const session of this.sessions.values()) session.close()
    this.sessions.clear()
    this.sockets.close()
  }

  /** Checks that apply to every request, before the token. */
  private checkSource(req: IncomingMessage): void {
    // A foreign Host means DNS rebinding: some site made its own name point at this machine
    if (!LOOPBACK_HOST.test(req.headers.host ?? '')) throw new RequestError(403, 'forbidden_host', 'Use 127.0.0.1.')
    const { origin } = req.headers
    if (origin !== undefined && !this.options.origins.includes(origin)) throw new RequestError(403, 'forbidden_origin', 'This page may not use the bridge.')
  }

  private async answer(req: IncomingMessage): Promise<Reply> {
    this.checkSource(req)
    if (req.method === 'OPTIONS') return { status: 204 }
    const path = `${req.method} ${(req.url ?? '/').split('?')[0]}`

    // Agents report here with a secret of their own, which is good for nothing else
    const hook = /^POST \/v1\/hooks\/([\w-]+)$/.exec(path)
    if (hook) {
      const secret = bearer(req)
      const session = [...this.sessions.values()].find(({ agentId, hookSecret }) => agentId === hook[1] && same(secret, digest(hookSecret)))
      if (!session) throw new RequestError(401, 'unauthorized', 'Unknown session.')
      const state = stateFromHook(await readJson(req, MAX_HOOK_BODY))
      if (state) session.setState(state)
      // Never a decision: approvals are answered in the agent's own screen
      return { status: 204 }
    }

    if (!same(bearer(req), this.tokenDigest)) throw new RequestError(401, 'unauthorized', 'The link has expired. Open the newest link from the terminal.')
    if (path === 'GET /v1/info') return { status: 200, body: this.info() }
    if (path === 'GET /v1/changes') {
      this.reading ??= readChanges(this.options.cwd).finally(() => (this.reading = null))
      return { status: 200, body: await this.reading }
    }
    if (path === 'POST /v1/sessions') {
      const input = await readJson(req, MAX_BODY)
      return { status: 201, body: this.start(input, (req.socket.address() as AddressInfo).port) }
    }
    const target = /^DELETE \/v1\/sessions\/([\w-]+)$/.exec(path)
    if (target) {
      const session = this.sessions.get(target[1]!)
      if (!session) throw new RequestError(404, 'unknown_session', 'This session is gone; the bridge was probably restarted.')
      session.close()
      this.sessions.delete(session.id)
      return { status: 204 }
    }
    throw new RequestError(404, 'not_found', 'No such endpoint.')
  }

  private info() {
    return {
      version: VERSION,
      protocol: PROTOCOL,
      cwd: this.options.cwd,
      agents: this.agents.map(({ id, name, launch }) => {
        try {
          launch({ url: '', secretEnv: '' })
          return { id, name, available: true }
        } catch (err) {
          return { id, name, available: false, reason: err instanceof Error ? err.message : 'Unavailable' }
        }
      }),
      sessions: [...this.sessions.values()].map(({ id, agentId, state }) => ({ id, agentId, state })),
    }
  }

  private start(input: unknown, port: number) {
    const spec = this.agents.find(({ id }) => id === (input as { agentId?: unknown } | null)?.agentId)
    if (!spec) throw new RequestError(404, 'unknown_agent', 'No such agent.')
    if (!isSize(input)) throw new RequestError(400, 'invalid_size', '"cols" and "rows" must be sensible whole numbers.')
    if (this.sessions.size >= MAX_SESSIONS) throw new RequestError(429, 'too_many_sessions', 'Too many open sessions. Close one first.')
    try {
      const session = new Session(spec, this.options.cwd, { cols: input.cols, rows: input.rows }, `http://127.0.0.1:${port}/v1/hooks/${spec.id}`)
      this.sessions.set(session.id, session)
      return { id: session.id }
    } catch (err) {
      if (err instanceof AgentUnavailableError) throw new RequestError(409, 'agent_unavailable', err.message)
      throw err
    }
  }

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const refuse = (status: string) => void socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
    socket.on('error', () => socket.destroy())
    try {
      this.checkSource(req)
    } catch {
      return refuse('403 Forbidden')
    }
    const offered = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((name) => name.trim())
    const token = offered.find((name) => name.startsWith(WS_TOKEN))?.slice(WS_TOKEN.length) ?? ''
    if (!offered.includes(WS_PROTOCOL) || !same(token, this.tokenDigest)) return refuse('401 Unauthorized')
    const session = this.sessions.get(/^\/v1\/sessions\/([\w-]+)$/.exec(req.url ?? '')?.[1] ?? '')
    if (!session) return refuse('404 Not Found')
    this.sockets.handleUpgrade(req, socket, head, (ws) => {
      ws.on('error', () => ws.terminate())
      session.attach(ws)
    })
  }
}

async function readJson(req: IncomingMessage, max: number): Promise<unknown> {
  // A JSON content type forces a CORS preflight, so other sites cannot send this as a "simple" request
  if (!req.headers['content-type']?.startsWith('application/json')) throw new RequestError(415, 'json_required', 'Send application/json.')
  let size = 0
  const chunks: Buffer[] = []
  // Breaking out of `for await` would destroy the socket before the answer is sent
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size <= max) chunks.push(chunk)
      else {
        req.pause()
        reject(new RequestError(413, 'too_large', 'The request is too large.'))
      }
    })
    req.once('end', resolve)
    req.once('error', reject)
  })
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'invalid_json', 'The body is not valid JSON.')
  }
}
