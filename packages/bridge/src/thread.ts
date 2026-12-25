import { randomUUID } from 'node:crypto'
import type { PermissionOption, RequestPermissionRequest, RequestPermissionResponse, StopReason } from '@agentclientprotocol/sdk'
import { EventType, type BaseEvent, type RunAgentInput } from '@ag-ui/core'
import type { AgentSession, OpenSession } from './acp.ts'
import { AgentUnavailableError, type AgentSpec } from './agents.ts'
import { Translator } from './translate.ts'

export class RequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export interface LoggedEvent {
  seq: number
  event: BaseEvent & Record<string, unknown>
}

interface Turn {
  cancelled: boolean
}

interface Pending {
  interruptId: string
  options: PermissionOption[]
  resolve: (response: RequestPermissionResponse) => void
}

const CANCELLED: RequestPermissionResponse = { outcome: { outcome: 'cancelled' } }
const CANCEL_GRACE_MS = 10_000

/** The text of the newest message; the agent keeps the history itself. */
export function promptText(input: RunAgentInput): string {
  const last = input.messages.at(-1)
  if (last?.role !== 'user') return ''
  if (typeof last.content === 'string') return last.content.trim()
  return last.content.flatMap((part) => (part.type === 'text' ? [part.text] : [])).join('\n').trim()
}

/**
 * One conversation with one agent process.
 *
 * ACP blocks inside a turn while it waits for an approval; AG-UI ends the run and expects a new one with the
 * answer. So a turn may span several runs: whatever the agent sends while no run is open waits in `queue`.
 * Closing the browser never stops a turn; only cancel() does.
 */
export class Thread {
  readonly log: LoggedEvent[] = []
  private readonly listeners = new Set<() => void>()
  private readonly queue: Array<() => void> = []
  private runId: string | null = null
  private turn: Turn | null = null
  private pending: Pending | null = null
  private session: Promise<AgentSession> | null = null
  private closed = false
  private readonly translator = new Translator((event) => this.append(event), `m_${randomUUID().slice(0, 8)}`)
  readonly id: string
  readonly spec: AgentSpec
  private readonly cwd: string
  private readonly open: OpenSession
  private readonly cancelGraceMs: number

  constructor(id: string, spec: AgentSpec, cwd: string, open: OpenSession, cancelGraceMs = CANCEL_GRACE_MS) {
    this.id = id
    this.spec = spec
    this.cwd = cwd
    this.open = open
    this.cancelGraceMs = cancelGraceMs
  }

  get state(): 'idle' | 'running' | 'waiting' {
    return this.runId ? 'running' : this.pending ? 'waiting' : 'idle'
  }

  /** Returns the log position where the new run starts. */
  startRun(input: RunAgentInput): number {
    if (this.runId) throw new RequestError(409, 'run_active', 'The agent is still working on the previous request.')
    if (this.log.some(({ event }) => event.type === EventType.RUN_STARTED && event.runId === input.runId)) throw new RequestError(409, 'duplicate_run', 'This run was already sent.')
    const from = this.log.length

    if (input.resume?.length) {
      const answer = input.resume.length === 1 ? input.resume[0]! : undefined
      const { pending } = this
      if (!pending || answer?.interruptId !== pending.interruptId) throw new RequestError(409, 'unknown_interrupt', 'This approval is no longer waiting for an answer.')
      let response = CANCELLED
      if (answer.status === 'resolved') {
        const optionId = (answer.payload as { optionId?: unknown } | undefined)?.optionId
        if (!pending.options.some((option) => option.optionId === optionId)) throw new RequestError(400, 'invalid_option', 'The answer is not one of the offered options.')
        response = { outcome: { outcome: 'selected', optionId: optionId as string } }
      }
      this.pending = null
      this.beginRun(input.runId, { ...input, messages: [] })
      pending.resolve(response)
      this.drain()
      return from
    }

    if (this.pending) throw new RequestError(409, 'answer_required', 'Answer the waiting approval first.')
    const text = promptText(input)
    if (!text) throw new RequestError(400, 'empty_prompt', 'The last message must be a user message with text.')
    const turn: Turn = { cancelled: false }
    this.turn = turn
    this.translator.beginTurn()
    this.beginRun(input.runId, { ...input, messages: input.messages.slice(-1) })
    this.drain()
    void this.runTurn(turn, text)
    return from
  }

  async cancel(): Promise<void> {
    const { turn } = this
    if (!turn) throw new RequestError(409, 'not_running', 'Nothing is running.')
    if (turn.cancelled) return
    turn.cancelled = true
    if (this.pending) {
      const { resolve } = this.pending
      this.pending = null
      this.beginRun(`cancel_${randomUUID()}`)
      resolve(CANCELLED)
      this.drain()
    }
    const session = await this.session?.catch(() => null)
    await session?.cancel().catch(() => {})
    const timer = setTimeout(() => {
      if (this.turn !== turn) return
      session?.close()
      this.session = null
      this.finish(turn, 'cancelled')
    }, this.cancelGraceMs)
    timer.unref()
  }

  close(): void {
    this.closed = true
    this.pending?.resolve(CANCELLED)
    this.pending = null
    void this.session?.then((session) => session.close()).catch(() => {})
    this.listeners.forEach((wake) => wake())
  }

  /** Yields logged events from `from`, then live ones until no run is open. */
  async *follow(from: number, signal: AbortSignal): AsyncGenerator<LoggedEvent | null> {
    let next = from
    let wake = () => {}
    const notify = () => wake()
    this.listeners.add(notify)
    signal.addEventListener('abort', notify)
    const heartbeat = setInterval(notify, 15_000)
    try {
      while (!signal.aborted) {
        if (next < this.log.length) {
          yield this.log[next++]!
          continue
        }
        if (!this.runId || this.closed) return
        await new Promise<void>((resolve) => (wake = resolve))
        if (next >= this.log.length) yield null // heartbeat
      }
    } finally {
      clearInterval(heartbeat)
      this.listeners.delete(notify)
      signal.removeEventListener('abort', notify)
    }
  }

  private async runTurn(turn: Turn, text: string): Promise<void> {
    try {
      this.session ??= this.startSession()
      const session = await this.session
      if (turn.cancelled) return this.finish(turn, 'cancelled')
      this.finish(turn, await session.prompt(text))
    } catch (err) {
      if (!(err instanceof AgentUnavailableError)) console.error(`[${this.spec.id}]`, err instanceof Error ? err.message : err)
      this.fail(turn, err instanceof Error ? err.message : 'The agent reported an error.')
    }
  }

  private startSession(): Promise<AgentSession> {
    const started = this.open(this.spec, this.cwd, {
      update: (update) => this.step(() => this.translator.update(update)),
      permission: (request) => this.askPermission(request),
      exit: (reason) => {
        this.session = null // the next message starts a fresh process
        if (this.turn) this.fail(this.turn, reason)
      },
    })
    started.then(
      (session) => this.closed && session.close(),
      () => (this.session = null),
    )
    return started
  }

  private askPermission(request: RequestPermissionRequest): Promise<RequestPermissionResponse> {
    return new Promise((resolve) => {
      const { turn } = this
      if (!turn) return resolve(CANCELLED)
      this.step(() => {
        if (turn.cancelled || this.turn !== turn) return resolve(CANCELLED)
        const { title, kind, input, diffs } = this.translator.permission(request.toolCall)
        const interruptId = randomUUID()
        this.pending = { interruptId, options: request.options, resolve }
        this.endRun({
          type: EventType.RUN_FINISHED,
          outcome: {
            type: 'interrupt',
            interrupts: [
              {
                id: interruptId,
                reason: 'tool_call',
                message: title,
                toolCallId: request.toolCall.toolCallId,
                responseSchema: { type: 'object', properties: { optionId: { type: 'string', enum: request.options.map((o) => o.optionId) } }, required: ['optionId'] },
                metadata: { kind, input, diffs, options: request.options.map(({ optionId, name, kind }) => ({ optionId, name, kind })) },
              },
            ],
          },
        })
      })
    })
  }

  private finish(turn: Turn, reason: StopReason): void {
    this.step(() => {
      if (this.turn !== turn) return
      this.turn = null
      const cancelled = turn.cancelled || reason === 'cancelled'
      if (!cancelled && reason !== 'end_turn') return this.endRun({ type: EventType.RUN_ERROR, message: `The agent stopped early (${reason}).`, code: reason })
      this.endRun({ type: EventType.RUN_FINISHED, outcome: { type: cancelled ? 'cancelled' : 'success' } })
    })
  }

  private fail(turn: Turn, message: string): void {
    if (this.turn !== turn) return
    if (turn.cancelled) return this.finish(turn, 'cancelled')
    if (this.pending) {
      // The process that waited for the answer is gone: report it in a run of its own
      this.pending = null
      this.beginRun(`error_${randomUUID()}`)
      this.drain()
    }
    this.step(() => {
      if (this.turn !== turn) return
      this.turn = null
      this.endRun({ type: EventType.RUN_ERROR, message, code: 'agent_error' })
    })
  }

  /** Runs now if a run is open, otherwise with the next run (also output of background work between turns). */
  private step(action: () => void): void {
    this.queue.push(action)
    this.drain()
  }

  private drain(): void {
    while (this.runId && this.queue.length) this.queue.shift()!()
  }

  private beginRun(runId: string, input?: RunAgentInput): void {
    this.runId = runId
    this.append({
      type: EventType.RUN_STARTED,
      threadId: this.id,
      runId,
      ...(input ? { input: { threadId: this.id, runId, messages: input.messages, tools: [], context: [], ...(input.resume ? { resume: input.resume } : {}) } } : {}),
    })
  }

  private endRun(event: BaseEvent & Record<string, unknown>): void {
    this.translator.closeForRunEnd()
    const { runId } = this
    this.runId = null
    this.append(event.type === EventType.RUN_FINISHED ? { ...event, threadId: this.id, runId } : event)
  }

  private append(event: BaseEvent & Record<string, unknown>): void {
    this.log.push({ seq: this.log.length + 1, event: { ...event, timestamp: Date.now() } })
    this.listeners.forEach((wake) => wake())
  }
}
