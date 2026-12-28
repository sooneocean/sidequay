import type { Backend, BridgeInfo, Changes, SessionState, Size, TerminalEvents, TerminalLink } from './backend.ts'

/** Must match the bridge's PROTOCOL. */
export const PROTOCOL = 2

export interface Link {
  port: number
  token: string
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
    saveLink(fresh)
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
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

const FIRST_RETRY_MS = 500
const LAST_RETRY_MS = 8000

export class BridgeClient implements Backend {
  private readonly link: Link
  constructor(link: Link) {
    this.link = link
  }

  private async request(path: string, init: RequestInit = {}): Promise<Response> {
    let res: Response
    try {
      res = await fetch(`http://127.0.0.1:${this.link.port}/v1${path}`, {
        ...init,
        headers: { authorization: `Bearer ${this.link.token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      })
    } catch {
      throw new BridgeError(0, 'unreachable')
    }
    if (res.ok) return res
    const body = (await res.json().catch(() => ({}))) as { message?: string }
    throw new BridgeError(res.status, body.message ?? `HTTP ${res.status}`)
  }

  info = async () => (await (await this.request('/info')).json()) as BridgeInfo
  changes = async () => (await (await this.request('/changes')).json()) as Changes
  start = async (agentId: string, size: Size) => ((await (await this.request('/sessions', { method: 'POST', body: JSON.stringify({ agentId, ...size }) })).json()) as { id: string }).id
  end = async (sessionId: string) => {
    await this.request(`/sessions/${sessionId}`, { method: 'DELETE' }).catch((err: BridgeError) => {
      if (err.status !== 404) throw err
    })
  }

  attach(sessionId: string, events: TerminalEvents): TerminalLink {
    let socket: WebSocket
    let closed = false
    let delay = FIRST_RETRY_MS
    let timer: ReturnType<typeof setTimeout> | undefined

    const connect = () => {
      const ws = new WebSocket(`ws://127.0.0.1:${this.link.port}/v1/sessions/${sessionId}`, ['sidequay', `token.${this.link.token}`])
      ws.binaryType = 'arraybuffer'
      socket = ws
      ws.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
        if (closed) return
        if (typeof data !== 'string') return events.output(new Uint8Array(data))
        const message = JSON.parse(data) as { type: string; cols: number; rows: number; state: SessionState; exitCode?: number }
        if (message.type === 'screen') {
          delay = FIRST_RETRY_MS
          events.screen(message)
          events.link('live')
        } else if (message.type === 'state') events.state(message.state, message.exitCode)
      }
      ws.onclose = ({ code }) => {
        if (closed) return
        if (code === 4001) return events.link('elsewhere')
        if (code === 4404) return events.link('gone')
        events.link('lost')
        timer = setTimeout(retry, delay)
        delay = Math.min(delay * 2, LAST_RETRY_MS)
      }
    }
    // A refused WebSocket does not say why, so ask first
    const retry = async () => {
      try {
        const { sessions } = await this.info()
        if (closed) return
        if (!sessions.some(({ id }) => id === sessionId)) return events.link('gone')
        connect()
      } catch (err) {
        if (closed) return
        if (err instanceof BridgeError && err.status === 401) return events.link('expired')
        timer = setTimeout(retry, delay)
        delay = Math.min(delay * 2, LAST_RETRY_MS)
      }
    }

    connect()
    const send = (data: Uint8Array | string) => {
      if (socket.readyState === WebSocket.OPEN) socket.send(data as Uint8Array<ArrayBuffer> | string)
    }
    return {
      send,
      resize: ({ cols, rows }) => send(JSON.stringify({ type: 'resize', cols, rows })),
      close: () => {
        closed = true
        clearTimeout(timer)
        socket.close()
      },
    }
  }
}
