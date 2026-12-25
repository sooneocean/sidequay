import type { AGUIEvent } from '@ag-ui/core'
import { describe, expect, it } from 'vitest'
import { parseLink, readEvents } from '../src/bridge.ts'
import { type Chat, changesOf, emptyChat, reduce } from '../src/chat.ts'
import { diffLines, withContext } from '../src/diff.ts'

const play = (events: object[], from = emptyChat) => events.reduce<Chat>((chat, event, i) => reduce(chat, event as AGUIEvent, from.seq + i + 1), from)
const diff = { path: '/w/a', oldText: null, newText: 'a' }
const asked = [
  { type: 'RUN_STARTED', threadId: 't', runId: 'r1', input: { threadId: 't', runId: 'r1', messages: [{ id: 'u', role: 'user', content: 'go' }], tools: [], context: [] } },
  { type: 'TOOL_CALL_START', toolCallId: 'a', toolCallName: 'Write', metadata: { title: 'Preparing', kind: 'edit' } },
  { type: 'TOOL_CALL_ARGS', toolCallId: 'a', delta: '{"f":1}' },
  { type: 'TOOL_CALL_END', toolCallId: 'a', metadata: { title: 'Write a', diffs: [diff] } },
  { type: 'RUN_FINISHED', threadId: 't', runId: 'r1', outcome: { type: 'interrupt', interrupts: [{ id: 'i', reason: 'tool_call', message: 'Write a', toolCallId: 'a', metadata: { kind: 'edit', diffs: [diff], options: [{ optionId: 'y', name: 'Yes', kind: 'allow_once' }] } }] } },
]
const result = (status: string) => ({ type: 'TOOL_CALL_RESULT', messageId: 'm', toolCallId: 'a', content: '', metadata: { status, diffs: [] } })
const again = { type: 'RUN_STARTED', threadId: 't', runId: 'r2', input: { threadId: 't', runId: 'r2', messages: [], tools: [], context: [] } }

describe('conversation', () => {
  it('shows an approval and keeps the tool open until it is answered', () => {
    const chat = play(asked)
    expect(chat).toMatchObject({ running: false, approval: { id: 'i', title: 'Write a', options: [{ optionId: 'y' }] } })
    expect(chat.items).toMatchObject([{ type: 'user', text: 'go' }, { type: 'tool', title: 'Write a', status: 'running', input: '{"f":1}' }])
    expect(play([again], chat)).toMatchObject({ running: true, approval: null })
  })

  it('counts a file as changed only when the edit went through', () => {
    expect(changesOf(play(asked), 'X')).toEqual([])
    expect(changesOf(play([again, result('failed')], play(asked)), 'X')).toEqual([])
    expect(changesOf(play([again, result('completed')], play(asked)), 'X')).toEqual([{ ...diff, id: 'a_0', agent: 'X' }])
  })

  it('ends open tools when the turn is stopped or fails', () => {
    const stopped = play([again, { type: 'RUN_FINISHED', threadId: 't', runId: 'r2', outcome: { type: 'cancelled' } }], play(asked))
    expect(stopped.items.slice(1)).toMatchObject([{ status: 'stopped' }, { type: 'stopped' }])
    const failed = play([again, { type: 'RUN_ERROR', message: 'boom' }], play(asked))
    expect(failed.items.slice(1)).toMatchObject([{ status: 'stopped' }, { type: 'error', text: 'boom' }])
  })

  it('ignores events it has already seen', () => {
    const chat = play(asked)
    expect(reduce(chat, again as AGUIEvent, 3)).toBe(chat)
  })
})

describe('stream', () => {
  it('reads events that are split anywhere, including inside a character', async () => {
    const bytes = new TextEncoder().encode(': ping\n\nid: 1\ndata: {"type":"CUSTOM","name":"你好"}\n\nid: 2\ndata: {"type":"CUSTOM","name":"b"}\n\n')
    const body = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]))
        controller.close()
      },
    })
    const seen: unknown[] = []
    await readEvents(new Response(body), (event, seq) => seen.push([seq, (event as { name: string }).name]))
    expect(seen).toEqual([[1, '你好'], [2, 'b']])
  })
})

describe('link', () => {
  it('accepts the printed link and nothing else', () => {
    const token = 'a'.repeat(43)
    expect(parseLink(`https://x.dev/#port=4319&token=${token}`)).toEqual({ port: 4319, token })
    for (const bad of ['', 'https://x.dev/', `#port=99999&token=${token}`, '#port=4319&token=short', `#port=1@evil&token=${token}`]) expect(parseLink(bad)).toBeNull()
  })
})

describe('diff', () => {
  const show = (a: string | null, b: string) => diffLines(a, b).map(({ sign, text }) => sign + text)
  it('finds changed lines', () => {
    expect(show('a\nb\nc\n', 'a\nx\nc\nd\n')).toEqual([' a', '-b', '+x', ' c', '+d'])
    expect(show(null, 'a\nb')).toEqual(['+a', '+b'])
    expect(show('a\n', '')).toEqual(['-a'])
  })
  it('hides unchanged stretches', () => {
    const old = Array.from({ length: 30 }, (_, i) => `l${i}`)
    const lines = withContext(diffLines(old.join('\n'), old.with(15, 'new').join('\n')))
    expect(lines).toHaveLength(10)
    expect([lines[0], lines.at(-1)]).toEqual([null, null])
  })
})
