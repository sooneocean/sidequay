// A small ACP agent. The prompt text picks what it does; FAKE_MODES picks the modes it offers.
import { closeSync } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { setTimeout as sleep } from 'node:timers/promises'
import { agent, methods, ndJsonStream, RequestError } from '@agentclientprotocol/sdk'

let mode = 'auto'
let cancelled = false
const options = [
  { optionId: 'yes', name: 'Allow', kind: 'allow_once' },
  { optionId: 'no', name: 'Reject', kind: 'reject_once' },
]

agent({ name: 'fake' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: 1, agentCapabilities: {} }))
  .onRequest(methods.agent.session.new, () => {
    if (process.env.FAKE_AUTH) throw new RequestError(-32000, 'Authentication required')
    return { sessionId: 's1', modes: { currentModeId: mode, availableModes: (process.env.FAKE_MODES ?? 'default,auto').split(',').map((id) => ({ id, name: id })) } }
  })
  .onRequest(methods.agent.session.setMode, ({ params }) => {
    mode = params.modeId
    return {}
  })
  .onNotification(methods.agent.session.cancel, () => {
    cancelled = true
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    cancelled = false
    const text = params.prompt[0].text
    const update = (u) => client.notify(methods.client.session.update, { sessionId: 's1', update: u })
    const say = (t, messageId) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t }, messageId })
    const ask = async (id) => {
      await update({ sessionUpdate: 'tool_call', toolCallId: id, name: 'Write', title: 'Preparing', kind: 'edit', status: 'pending', rawInput: {} })
      const diff = { type: 'diff', path: `/w/${id}.txt`, oldText: null, newText: id }
      const { outcome } = await client.request(methods.client.session.requestPermission, { sessionId: 's1', options, toolCall: { toolCallId: id, title: `Write ${id}.txt`, rawInput: { file: id }, content: [diff] } })
      const ok = outcome.outcome === 'selected' && outcome.optionId === 'yes'
      await update({ sessionUpdate: 'tool_call_update', toolCallId: id, status: ok ? 'completed' : 'failed', content: ok ? [diff] : [{ type: 'content', content: { type: 'text', text: 'rejected' } }] })
      return outcome.outcome === 'cancelled' ? 'cancelled' : ok ? 'allowed' : 'rejected'
    }
    if (text === 'mode') await say(mode)
    else if (text === 'ask') await say(`${await ask('a')}`)
    else if (text === 'ask two') await say((await Promise.all([ask('a'), ask('b')])).join(' '))
    else if (text === 'crash') process.exit(3)
    else if (text === 'close, then crash') {
      closeSync(1)
      setTimeout(() => process.exit(4), 200)
      await new Promise(() => {})
    } else if (text === 'close and hang') {
      closeSync(1)
      await new Promise(() => {})
    } else if (text === 'crash while asking') {
      setTimeout(() => process.exit(3), 100)
      await ask('a')
    } else if (text === 'slow' || text === 'stubborn') {
      for (let i = 0; i < 200 && !(cancelled && text === 'slow'); i++) {
        await say('.')
        await sleep(20)
      }
    } else if (text === 'refuse') return { stopReason: 'refusal' }
    else if (text === 'background') setTimeout(() => void say('late').then(() => say(' news')), 50)
    else if (text === 'vendor') {
      await client.notify('_auth/status_update', { email: 'someone@example.com' })
      await update({ sessionUpdate: 'session_info_update', title: 'someone@example.com' })
      await say('ok')
    } else {
      await update({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hmm' } })
      await update({ sessionUpdate: 'plan', entries: [{ content: 'Read', status: 'in_progress', priority: 'medium' }] })
      await say('Hel', 'm1')
      await say('lo', 'm1')
      await update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read x', kind: 'read', status: 'completed', rawInput: { path: 'x' }, rawOutput: 'contents' })
      await say('Bye', 'm2')
    }
    return { stopReason: cancelled ? 'cancelled' : 'end_turn' }
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)))
