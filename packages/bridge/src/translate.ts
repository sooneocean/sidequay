import type { SessionUpdate, ToolCall, ToolCallContent, ToolCallUpdate } from '@agentclientprotocol/sdk'
import { EventType, type BaseEvent } from '@ag-ui/core'

export type Emit = (event: BaseEvent & Record<string, unknown>) => void

/** Keeps one huge file or command output from filling the event log and the page. */
const MAX_TEXT = 40_000
export const clip = (text: string, max = MAX_TEXT) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length - max} more characters)` : text)

export interface ToolDiff {
  path: string
  oldText: string | null
  newText: string
}

interface ToolState {
  name: string
  title: string
  kind: string
  input: unknown
  diffs: ToolDiff[]
  output: string
  argsSent: boolean
  done: boolean
}

function readContent(content: readonly ToolCallContent[]): { diffs: ToolDiff[]; output: string } {
  const diffs: ToolDiff[] = []
  const output: string[] = []
  for (const part of content) {
    if (part.type === 'diff') diffs.push({ path: part.path, oldText: part.oldText == null ? null : clip(part.oldText), newText: clip(part.newText) })
    else if (part.type === 'content') output.push(part.content.type === 'text' ? part.content.text : `[${part.content.type}]`)
  }
  return { diffs, output: output.join('\n') }
}

const asText = (value: unknown) => (typeof value === 'string' ? value : value === undefined || value === null ? '' : JSON.stringify(value))

/**
 * Turns ACP session updates into AG-UI events.
 *
 * One ACP turn can span several AG-UI runs (each approval ends a run), so tool calls outlive a run
 * while text and reasoning messages are closed with it.
 */
export class Translator {
  private readonly tools = new Map<string, ToolState>()
  private open: { kind: 'text' | 'reasoning'; id: string; sourceId: string | undefined } | null = null
  private messages = 0
  private turns = 0
  private readonly emit: Emit
  private readonly prefix: string

  constructor(emit: Emit, prefix: string) {
    this.emit = emit
    this.prefix = prefix
  }

  /** Each turn shows its own plan. */
  beginTurn(): void {
    this.turns++
  }

  update(update: SessionUpdate): void {
    switch (update.sessionUpdate) {
      case 'agent_message_chunk':
      case 'agent_thought_chunk': {
        const kind = update.sessionUpdate === 'agent_message_chunk' ? 'text' : 'reasoning'
        const delta = update.content.type === 'text' ? update.content.text : `[${update.content.type}]`
        if (delta) this.write(kind, update.messageId ?? undefined, delta)
        return
      }
      case 'tool_call':
      case 'tool_call_update':
        return this.tool(update)
      case 'plan':
        this.closeMessage()
        return this.emit({
          type: EventType.ACTIVITY_SNAPSHOT,
          messageId: `${this.prefix}_plan${this.turns}`,
          activityType: 'PLAN',
          content: { entries: update.entries.map(({ content, status }) => ({ content, status })) },
          replace: true,
        })
      case 'current_mode_update':
        return this.emit({ type: EventType.CUSTOM, name: 'mode', value: { modeId: update.currentModeId } })
    }
  }

  /** Registers what a permission request says about its tool call and makes its arguments visible. */
  permission(toolCall: ToolCallUpdate): { title: string; kind: string; input: unknown; diffs: ToolDiff[] } {
    this.tool(toolCall)
    const tool = this.tools.get(toolCall.toolCallId)!
    this.sendArgs(toolCall.toolCallId, tool)
    return { title: tool.title, kind: tool.kind, input: tool.input, diffs: tool.diffs }
  }

  /** Must run before RUN_FINISHED: AG-UI allows no open message or tool call after it. */
  closeForRunEnd(): void {
    this.closeMessage()
    for (const [id, tool] of this.tools) this.sendArgs(id, tool)
  }

  private write(kind: 'text' | 'reasoning', sourceId: string | undefined, delta: string): void {
    if (this.open?.kind !== kind || this.open.sourceId !== sourceId) {
      this.closeMessage()
      const id = `${this.prefix}_m${++this.messages}`
      this.open = { kind, id, sourceId }
      if (kind === 'text') this.emit({ type: EventType.TEXT_MESSAGE_START, messageId: id, role: 'assistant' })
      else {
        this.emit({ type: EventType.REASONING_START, messageId: id })
        this.emit({ type: EventType.REASONING_MESSAGE_START, messageId: id, role: 'reasoning' })
      }
    }
    this.emit({ type: kind === 'text' ? EventType.TEXT_MESSAGE_CONTENT : EventType.REASONING_MESSAGE_CONTENT, messageId: this.open!.id, delta })
  }

  private closeMessage(): void {
    if (!this.open) return
    const { kind, id: messageId } = this.open
    this.open = null
    if (kind === 'text') return this.emit({ type: EventType.TEXT_MESSAGE_END, messageId })
    this.emit({ type: EventType.REASONING_MESSAGE_END, messageId })
    this.emit({ type: EventType.REASONING_END, messageId })
  }

  private tool(update: ToolCall | ToolCallUpdate): void {
    const id = update.toolCallId
    let tool = this.tools.get(id)
    const first = !tool
    tool ??= { name: '', title: '', kind: 'other', input: undefined, diffs: [], output: '', argsSent: false, done: false }
    this.tools.set(id, tool)
    if (update.title) tool.title = update.title
    if (update.kind) tool.kind = update.kind
    if (update.name) tool.name = update.name
    // Claude Code announces a call with an empty input and fills it in later
    if (update.rawInput !== undefined && update.rawInput !== null) tool.input = update.rawInput
    if (update.content) {
      const { diffs, output } = readContent(update.content)
      if (diffs.length) tool.diffs = diffs
      if (output) tool.output = output
    }
    if (!tool.output && update.rawOutput !== undefined) tool.output = asText(update.rawOutput)

    if (first) {
      this.closeMessage()
      this.emit({
        type: EventType.TOOL_CALL_START,
        toolCallId: id,
        toolCallName: tool.name || tool.title || tool.kind,
        metadata: { title: tool.title, kind: tool.kind },
      })
    }
    if ((update.status === 'completed' || update.status === 'failed') && !tool.done) {
      this.sendArgs(id, tool)
      tool.done = true
      this.closeMessage()
      this.emit({
        type: EventType.TOOL_CALL_RESULT,
        messageId: `${id}_result`,
        toolCallId: id,
        role: 'tool',
        content: clip(tool.output === '{}' ? '' : tool.output),
        metadata: { status: update.status, title: tool.title, kind: tool.kind, diffs: tool.diffs },
      })
    }
  }

  private sendArgs(toolCallId: string, tool: ToolState): void {
    if (tool.argsSent) return
    tool.argsSent = true
    this.emit({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta: clip(JSON.stringify(tool.input ?? {})) })
    this.emit({ type: EventType.TOOL_CALL_END, toolCallId, metadata: { title: tool.title, kind: tool.kind, diffs: tool.diffs } })
  }
}
