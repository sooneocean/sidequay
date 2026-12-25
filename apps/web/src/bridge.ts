import type { AGUIEvent } from '@ag-ui/core'

export interface Link {
  port: number
  token: string
}
export interface AgentInfo {
  id: string
  name: string
  available: boolean
  reason?: string
}
export interface BridgeInfo {
  version: string
  cwd: string
  agents: AgentInfo[]
  threads: Array<{ id: string; agentId: string; state: 'idle' | 'running' | 'waiting' }>
}

const KEY = 'sidequay-link'

export function parseLink(text: string): Link | null {
  const params = new URLSearchParams(text.slice(text.indexOf('#') + 1).trim())
  const port = Number(params.get('port'))
  const token = params.get('token') ?? ''
  return Number.isInteger(port) && port > 0 && port < 65536 && /^[\w-]{20,}$/.test(token) ? { port, token } : null
}

/** Takes the link out of the address bar, so it does not end up in screenshots, bookmarks or history. */
export function takeLink(): Link | null {
  const fresh = parseLink(location.hash)
  if (fresh) {
    sessionStorage.setItem(KEY, `port=${fresh.port}&token=${fresh.token}`)
    history.replaceState(null, '', location.pathname)
    return fresh
  }
  return parseLink(sessionStorage.getItem(KEY) ?? '')
}
export const forgetLink = () => sessionStorage.removeItem(KEY)
export const saveLink = (link: Link) => sessionStorage.setItem(KEY, `port=${link.port}&token=${link.token}`)

export class BridgeError extends Error {
  /** 0: the bridge could not be reached. */
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export class BridgeClient {
  private readonly link: Link
  constructor(link: Link) {
    this.link = link
  }

  async request(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response
    try {
      res = await fetch(`http://127.0.0.1:${this.link.port}/v1${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.link.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      })
    } catch (err) {
      if (init.signal?.aborted) throw err
      throw new BridgeError(0, 'unreachable', 'unreachable')
    }
    if (res.ok) return res
    const body = (await res.json().catch(() => ({}))) as { code?: string; message?: string }
    throw new BridgeError(res.status, body.code ?? 'error', body.message ?? `HTTP ${res.status}`)
  }

  info = async () => (await (await this.request('/info')).json()) as BridgeInfo
  cancel = (threadId: string) => this.request(`/threads/${threadId}/cancel`, { method: 'POST' })
  remove = (threadId: string) => this.request(`/threads/${threadId}`, { method: 'DELETE' })
  events = (threadId: string, after: number, signal: AbortSignal) => this.request(`/threads/${threadId}/events?after=${after}`, { signal })
  run = (agentId: string, input: object, signal: AbortSignal) => this.request(`/agents/${agentId}/runs`, { method: 'POST', body: JSON.stringify(input), signal })
}

/** Reads an AG-UI event stream. Resolves when the server ends it; rejects when the connection breaks. */
export async function readEvents(res: Response, onEvent: (event: AGUIEvent, seq: number) => void): Promise<void> {
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return
    buffer += value
    const blocks = buffer.split('\n\n')
    buffer = blocks.pop()!
    for (const block of blocks) {
      const data = /^data: (.*)$/m.exec(block)?.[1]
      if (data) onEvent(JSON.parse(data) as AGUIEvent, Number(/^id: (\d+)$/m.exec(block)?.[1] ?? 0))
    }
  }
}
