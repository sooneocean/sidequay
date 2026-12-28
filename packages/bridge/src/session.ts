import { randomBytes, randomUUID } from 'node:crypto'
import { chmodSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import serialize from '@xterm/addon-serialize'
import headless from '@xterm/headless'
import { spawn, type IPty } from 'node-pty'
import type { WebSocket } from 'ws'
import type { AgentSpec } from './agents.ts'

/** `open`: running, but this agent does not say whether it is busy. */
export type SessionState = 'open' | 'idle' | 'working' | 'waiting' | 'exited'
export interface Size {
  cols: number
  rows: number
}

export const HOOK_SECRET_ENV = 'SIDEQUAY_HOOK_SECRET'
const SCROLLBACK = 5000
/** A page that reads too slowly is cut off; it reconnects and gets the current screen instead of the backlog. */
const MAX_BACKLOG = 8_000_000
/** Set when the bridge itself was started from Claude Code. They would make the new one believe it is nested. */
const PARENT_SESSION_ENV = ['CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID', 'CLAUDE_CODE_CHILD_SESSION']

export const isSize = (value: unknown): value is Size => {
  const { cols, rows } = (value ?? {}) as Partial<Size>
  return Number.isInteger(cols) && Number.isInteger(rows) && cols! >= 2 && cols! <= 500 && rows! >= 2 && rows! <= 300
}

/** node-pty's macOS package loses the executable bit of its helper, and then nothing can be started. */
function repairSpawnHelper(): void {
  if (process.platform !== 'darwin') return
  const root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'))
  const helper = join(root, 'prebuilds', `darwin-${process.arch}`, 'spawn-helper')
  try {
    if (!(statSync(helper).mode & 0o100)) chmodSync(helper, 0o755)
  } catch {
    // Built from source instead, which gets it right
  }
}
repairSpawnHelper()

/** What a Claude Code hook event says about the session, or null if it says nothing. */
export function stateFromHook(event: unknown): SessionState | null {
  const { hook_event_name: name, notification_type: kind } = (event ?? {}) as Record<string, unknown>
  switch (name) {
    case 'UserPromptSubmit':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      return 'working'
    case 'PermissionRequest':
      return 'waiting'
    case 'Notification':
      return kind === 'permission_prompt' || kind === 'elicitation_dialog' ? 'waiting' : null
    case 'Stop':
    case 'StopFailure':
    case 'Interrupt':
      return 'idle'
    default:
      return null
  }
}

/**
 * One agent in its own terminal. It keeps running without a page. A second, invisible terminal follows the output,
 * so a page that connects later gets the exact screen instead of a replay of everything.
 */
export class Session {
  readonly id = randomUUID()
  readonly hookSecret = randomBytes(24).toString('base64url')
  readonly agentId: string
  state: SessionState = 'open'
  private exitCode: number | null = null
  private readonly pty: IPty
  private readonly screen: InstanceType<typeof headless.Terminal>
  private readonly serializer = new serialize.SerializeAddon()
  private page: WebSocket | null = null

  constructor(spec: AgentSpec, cwd: string, size: Size, hookUrl: string) {
    this.agentId = spec.id
    const { command, args } = spec.launch({ url: hookUrl, secretEnv: HOOK_SECRET_ENV })
    const env: NodeJS.ProcessEnv = { ...process.env, TERM: 'xterm-256color', COLORTERM: 'truecolor', [HOOK_SECRET_ENV]: this.hookSecret }
    for (const name of PARENT_SESSION_ENV) delete env[name]
    this.screen = new headless.Terminal({ ...size, scrollback: SCROLLBACK, allowProposedApi: true })
    this.screen.loadAddon(this.serializer)
    this.pty = spawn(command, args, { ...size, cwd, env, name: 'xterm-256color', encoding: null })
    // Programs ask the terminal questions when they start. Without a page, nobody else would answer.
    this.screen.onData((answer) => {
      if (!this.page) this.write(answer)
    })
    this.pty.onData((data) => {
      const chunk = data as unknown as Buffer // because of encoding: null
      this.screen.write(chunk, () => this.send(chunk))
    })
    this.pty.onExit(({ exitCode }) => {
      this.exitCode = exitCode
      // After the output that is still being processed
      this.screen.write('', () => this.setState('exited'))
    })
  }

  private get running(): boolean {
    return this.exitCode === null
  }

  setState(state: SessionState): void {
    if (this.state === state || this.state === 'exited') return
    this.state = state
    this.send(this.status())
  }

  /** Shows the session on a page. The newest page wins. */
  attach(socket: WebSocket): void {
    socket.on('message', (data, binary) => {
      if (this.page === socket) this.receive(data as Buffer, binary)
    })
    socket.once('close', () => {
      if (this.page === socket) this.page = null
    })
    // The callback runs once all earlier output is on the screen, so nothing is lost or doubled
    this.screen.write('', () => {
      if (socket.readyState !== socket.OPEN) return
      this.page?.close(4001, 'opened elsewhere')
      this.page = socket
      const { cols, rows } = this.screen
      this.send(JSON.stringify({ type: 'screen', cols, rows }))
      this.send(Buffer.from(this.serializer.serialize({ scrollback: SCROLLBACK })))
      this.send(this.status())
    })
  }

  close(): void {
    this.page?.close(4404, 'closed')
    this.page = null
    if (!this.running) return
    const signal = (name: NodeJS.Signals) => {
      try {
        // The agent leads its own process group, so the tools it started stop with it
        process.kill(-this.pty.pid, name)
      } catch {
        // already gone
      }
    }
    signal('SIGHUP')
    setTimeout(() => this.running && signal('SIGKILL'), 3000)
  }

  private receive(data: Buffer, binary: boolean): void {
    if (binary) return this.write(data)
    let message: unknown
    try {
      message = JSON.parse(data.toString())
    } catch {
      return
    }
    if ((message as { type?: unknown } | null)?.type !== 'resize' || !isSize(message) || !this.running) return
    this.screen.resize(message.cols, message.rows)
    this.pty.resize(message.cols, message.rows)
  }

  private write(data: string | Buffer): void {
    if (this.running) this.pty.write(data)
  }

  private status(): string {
    return JSON.stringify({ type: 'state', state: this.state, ...(this.exitCode === null ? {} : { exitCode: this.exitCode }) })
  }

  private send(data: string | Buffer): void {
    if (!this.page) return
    if (this.page.bufferedAmount > MAX_BACKLOG) return this.page.terminate()
    this.page.send(data)
  }
}
