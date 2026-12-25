import { type AGUIEvent, EventType } from '@ag-ui/core'

export interface FileDiff {
  path: string
  oldText: string | null
  newText: string
}
export interface ToolItem {
  type: 'tool'
  id: string
  title: string
  kind: string
  input: string
  output: string
  diffs: FileDiff[]
  status: 'running' | 'completed' | 'failed' | 'stopped'
}
type Note<T extends string> = { type: T; id: string; text: string }
export type Item =
  | Note<'user'>
  | Note<'text'>
  | Note<'reasoning'>
  | Note<'error'>
  | { type: 'stopped'; id: string }
  | { type: 'plan'; id: string; entries: Array<{ content: string; status: string }> }
  | ToolItem
export interface Approval {
  id: string
  title: string
  kind: string
  input: unknown
  diffs: FileDiff[]
  options: Array<{ optionId: string; name: string; kind: string }>
}
export interface Chat {
  items: Item[]
  running: boolean
  approval: Approval | null
  /** Position of the last event seen, to continue from after a lost connection. */
  seq: number
}

export const emptyChat: Chat = { items: [], running: false, approval: null, seq: 0 }

type Meta = { title?: string; kind?: string; diffs?: FileDiff[]; status?: string }
const metaOf = (event: AGUIEvent) => (event.metadata ?? {}) as Meta

function patch<T extends Item['type']>(items: Item[], type: T, id: string, change: (item: Extract<Item, { type: T }>) => Item): Item[] {
  const at = items.findLastIndex((item) => item.type === type && item.id === id)
  if (at < 0) return items
  return items.with(at, change(items[at] as Extract<Item, { type: T }>))
}

/** Folds one event into the conversation. Events already seen are ignored, so streams may overlap. */
export function reduce(chat: Chat, event: AGUIEvent, seq: number): Chat {
  if (seq <= chat.seq) return chat
  const next = { ...chat, seq }
  const { items } = chat
  switch (event.type) {
    case EventType.RUN_STARTED: {
      const asked = event.input?.messages.at(-1)
      const text = asked?.role === 'user' && typeof asked.content === 'string' ? asked.content : ''
      return { ...next, running: true, approval: null, items: text ? [...items, { type: 'user', id: `${event.runId}_ask`, text }] : items }
    }
    case EventType.TEXT_MESSAGE_START:
      return { ...next, items: [...items, { type: 'text', id: event.messageId, text: '' }] }
    case EventType.TEXT_MESSAGE_CONTENT:
      return { ...next, items: patch(items, 'text', event.messageId, (item) => ({ ...item, text: item.text + event.delta })) }
    case EventType.REASONING_MESSAGE_START:
      return { ...next, items: [...items, { type: 'reasoning', id: event.messageId, text: '' }] }
    case EventType.REASONING_MESSAGE_CONTENT:
      return { ...next, items: patch(items, 'reasoning', event.messageId, (item) => ({ ...item, text: item.text + event.delta })) }
    case EventType.ACTIVITY_SNAPSHOT: {
      if (event.activityType !== 'PLAN') return next
      const plan: Item = { type: 'plan', id: event.messageId, entries: (event.content as { entries: Array<{ content: string; status: string }> }).entries }
      const known = items.some((item) => item.type === 'plan' && item.id === plan.id)
      return { ...next, items: known ? patch(items, 'plan', plan.id, () => plan) : [...items, plan] }
    }
    case EventType.TOOL_CALL_START: {
      const { title, kind } = metaOf(event)
      return { ...next, items: [...items, { type: 'tool', id: event.toolCallId, title: title || event.toolCallName, kind: kind ?? 'other', input: '', output: '', diffs: [], status: 'running' }] }
    }
    case EventType.TOOL_CALL_ARGS:
      return { ...next, items: patch(items, 'tool', event.toolCallId, (item) => ({ ...item, input: item.input + event.delta })) }
    case EventType.TOOL_CALL_END: {
      const { title, diffs } = metaOf(event)
      return { ...next, items: patch(items, 'tool', event.toolCallId, (item) => ({ ...item, title: title || item.title, diffs: diffs ?? item.diffs })) }
    }
    case EventType.TOOL_CALL_RESULT: {
      const { title, diffs, status } = metaOf(event)
      const output = typeof event.content === 'string' ? event.content : ''
      return { ...next, items: patch(items, 'tool', event.toolCallId, (item) => ({ ...item, title: title || item.title, diffs: diffs?.length ? diffs : item.diffs, output, status: status === 'failed' ? 'failed' : 'completed' })) }
    }
    case EventType.RUN_FINISHED: {
      if (event.outcome?.type === 'interrupt') {
        const [first] = event.outcome.interrupts
        const meta = (first!.metadata ?? {}) as Partial<Approval>
        return { ...next, running: false, approval: { id: first!.id, title: first!.message ?? '', kind: meta.kind ?? 'other', input: meta.input, diffs: meta.diffs ?? [], options: meta.options ?? [] } }
      }
      const settled = settle(items)
      return { ...next, running: false, items: event.outcome?.type === 'cancelled' ? [...settled, { type: 'stopped', id: `stopped_${seq}` }] : settled }
    }
    case EventType.RUN_ERROR:
      return { ...next, running: false, approval: null, items: [...settle(items), { type: 'error', id: `error_${seq}`, text: event.message }] }
    default:
      return next
  }
}

/** Tools without a result when the turn is over will never get one. */
const settle = (items: Item[]) => items.map((item) => (item.type === 'tool' && item.status === 'running' ? { ...item, status: 'stopped' as const } : item))

export interface Change extends FileDiff {
  id: string
  agent: string
}
/** Files the agent really changed: proposals that were rejected or stopped are left out. */
export const changesOf = (chat: Chat, agent: string): Change[] =>
  chat.items.flatMap((item) => (item.type === 'tool' && item.status === 'completed' ? item.diffs.map((diff, i) => ({ ...diff, id: `${item.id}_${i}`, agent })) : []))
