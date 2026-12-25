import { createHash, timingSafeEqual } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { Readable } from 'node:stream'
import { RunAgentInputSchema } from '@ag-ui/core/schemas'
import type { RunAgentInput } from '@ag-ui/core'
import { openAcpSession, type OpenSession } from './acp.ts'
import { builtinAgents, type AgentSpec } from './agents.ts'
import { RequestError, Thread } from './thread.ts'
import { VERSION } from './version.ts'

export interface BridgeOptions {
  token: string
  cwd: string
  /** Exact origins of the pages that may talk to the bridge. */
  origins: readonly string[]
  agents?: readonly AgentSpec[]
  openSession?: OpenSession
  /** How long a cancelled agent may take to stop before its process is ended. */
  cancelGraceMs?: number
}

const MAX_BODY = 1_000_000
const MAX_THREADS = 8
const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost)(:\d+)?$/
const THREAD_ID = /^[\w-]{1,100}$/

const digest = (text: string) => createHash('sha256').update(text).digest()

export class Bridge {
  private readonly threads = new Map<string, Thread>()
  private readonly agents: readonly AgentSpec[]
  private readonly tokenDigest: Buffer
  private readonly options: BridgeOptions

  constructor(options: BridgeOptions) {
    this.options = options
    this.agents = options.agents ?? builtinAgents
    this.tokenDigest = digest(options.token)
  }

  /** Web-standard on purpose, so the same handler can run outside Node later. */
  readonly fetch = async (req: Request): Promise<Response> => {
    const origin = req.headers.get('origin')
    // A foreign Host means DNS rebinding: some site made its own name point at this machine
    if (!LOOPBACK_HOST.test(req.headers.get('host') ?? '')) return problem(403, 'forbidden_host', 'Use 127.0.0.1.')
    if (origin !== null && !this.options.origins.includes(origin)) return problem(403, 'forbidden_origin', 'This page may not use the bridge.')

    const cors: Record<string, string> = origin
      ? {
          'access-control-allow-origin': origin,
          'access-control-allow-headers': 'authorization, content-type',
          'access-control-allow-methods': 'GET, POST, DELETE',
          'access-control-allow-private-network': 'true',
          'access-control-max-age': '600',
          vary: 'Origin',
        }
      : {}
    let res: Response
    try {
      res = req.method === 'OPTIONS' ? new Response(null, { status: 204 }) : await this.route(req)
    } catch (err) {
      if (err instanceof RequestError) res = problem(err.status, err.code, err.message)
      else {
        console.error(err)
        res = problem(500, 'internal', 'The bridge hit an unexpected error. See its terminal.')
      }
    }
    for (const [name, value] of Object.entries(cors)) res.headers.set(name, value)
    return res
  }

  close(): void {
    for (const thread of this.threads.values()) thread.close()
    this.threads.clear()
  }

  private async route(req: Request): Promise<Response> {
    const given = /^Bearer (.+)$/.exec(req.headers.get('authorization') ?? '')?.[1] ?? ''
    if (!timingSafeEqual(digest(given), this.tokenDigest)) throw new RequestError(401, 'unauthorized', 'The link has expired. Open the newest link from the terminal.')

    const url = new URL(req.url)
    const path = `${req.method} ${url.pathname}`
    if (path === 'GET /v1/info') return Response.json(this.info(), { headers: { 'cache-control': 'no-store' } })

    const run = /^POST \/v1\/agents\/([\w-]+)\/runs$/.exec(path)
    if (run) return this.run(run[1]!, req)

    const target = /^(GET|POST|DELETE) \/v1\/threads\/([\w-]+)(?:\/(events|cancel))?$/.exec(path)
    const thread = target && this.threads.get(target[2]!)
    if (target && !thread) throw new RequestError(404, 'unknown_thread', 'This conversation is gone; the bridge was probably restarted.')
    if (thread) {
      switch (`${target[1]} ${target[3] ?? ''}`) {
        case 'GET events': {
          const after = Number(url.searchParams.get('after') ?? 0)
          if (!Number.isSafeInteger(after) || after < 0) throw new RequestError(400, 'invalid_position', '"after" must be a whole number.')
          return sse(thread, after, req.signal)
        }
        case 'POST cancel':
          await thread.cancel()
          return Response.json({ ok: true })
        case 'DELETE ':
          thread.close()
          this.threads.delete(thread.id)
          return Response.json({ ok: true })
      }
    }
    throw new RequestError(404, 'not_found', 'No such endpoint.')
  }

  private info() {
    return {
      version: VERSION,
      cwd: this.options.cwd,
      agents: this.agents.map(({ id, name, launch }) => {
        try {
          launch()
          return { id, name, available: true }
        } catch (err) {
          return { id, name, available: false, reason: err instanceof Error ? err.message : 'Unavailable' }
        }
      }),
      threads: [...this.threads.values()].map(({ id, spec, state }) => ({ id, agentId: spec.id, state })),
    }
  }

  private async run(agentId: string, req: Request): Promise<Response> {
    const spec = this.agents.find((agent) => agent.id === agentId)
    if (!spec) throw new RequestError(404, 'unknown_agent', 'No such agent.')
    // A JSON content type forces a CORS preflight, so other sites cannot send this as a "simple" request
    if (!req.headers.get('content-type')?.startsWith('application/json')) throw new RequestError(415, 'json_required', 'Send application/json.')
    const parsed = RunAgentInputSchema.safeParse(await readJson(req))
    if (!parsed.success || !THREAD_ID.test(parsed.data.threadId) || !THREAD_ID.test(parsed.data.runId)) throw new RequestError(400, 'invalid_input', 'Not a valid AG-UI RunAgentInput.')
    const input = parsed.data as RunAgentInput

    let thread = this.threads.get(input.threadId)
    if (thread && thread.spec !== spec) throw new RequestError(409, 'other_agent', 'This conversation belongs to another agent.')
    if (!thread) {
      if (this.threads.size >= MAX_THREADS) throw new RequestError(429, 'too_many_threads', 'Too many open conversations. Close one first.')
      thread = new Thread(input.threadId, spec, this.options.cwd, this.options.openSession ?? openAcpSession, this.options.cancelGraceMs)
    }
    const from = thread.startRun(input)
    this.threads.set(thread.id, thread)
    return sse(thread, from, req.signal)
  }
}

const problem = (status: number, code: string, message: string) => Response.json({ code, message }, { status })

async function readJson(req: Request): Promise<unknown> {
  let size = 0
  const chunks: Uint8Array[] = []
  for await (const chunk of req.body ?? []) {
    size += chunk.length
    if (size > MAX_BODY) throw new RequestError(413, 'too_large', 'The request is too large.')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestError(400, 'invalid_json', 'The body is not valid JSON.')
  }
}

function sse(thread: Thread, from: number, signal: AbortSignal): Response {
  const gone = new AbortController()
  const events = thread.follow(from, AbortSignal.any([signal, gone.signal]))
  const encoder = new TextEncoder()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await events.next()
      if (done) return controller.close()
      controller.enqueue(encoder.encode(value ? `id: ${value.seq}\ndata: ${JSON.stringify(value.event)}\n\n` : ': ping\n\n'))
    },
    cancel: () => gone.abort(),
  })
  return new Response(body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } })
}

/** Serves a bridge on the loopback interface only. */
export async function listen(bridge: Bridge, port: number): Promise<Server> {
  const server = createServer(async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    try {
      const headers = new Headers()
      for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : value)
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS'
      const response = await bridge.fetch(
        new Request(new URL(req.url ?? '/', 'http://127.0.0.1'), {
          method: req.method,
          headers,
          signal: abort.signal,
          ...(hasBody ? { body: Readable.toWeb(req) as ReadableStream, duplex: 'half' } : {}),
        } as RequestInit),
      )
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (!response.body) return void res.end()
      const reader = response.body.getReader()
      res.once('close', () => void reader.cancel().catch(() => {}))
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        res.write(value)
      }
      res.end()
    } catch (err) {
      if (!abort.signal.aborted) console.error(err)
      if (!res.headersSent) res.writeHead(400)
      res.end()
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolve)
  })
  return server
}
