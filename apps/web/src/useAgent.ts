import type { AGUIEvent } from '@ag-ui/core'
import { useCallback, useEffect, useRef, useState } from 'react'
import { type BridgeClient, BridgeError, readEvents } from './bridge.ts'
import { type Chat, emptyChat, reduce } from './chat.ts'
import { t } from './i18n.ts'

const uid = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
const RETRY_MS = 1500

export interface AgentHandle {
  chat: Chat
  /** The connection broke while the agent was working. */
  offline: boolean
  notice: string | null
  /** Resolves to false when the bridge did not take the message. */
  send(text: string): Promise<boolean>
  answer(optionId: string): void
  stop(): void
  reset(): void
}

export function useAgent(client: BridgeClient, agentId: string, existingThread: string | undefined, onExpired: () => void): AgentHandle {
  const [chat, setChat] = useState<Chat>(emptyChat)
  const [offline, setOffline] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const current = useRef(chat)
  const thread = useRef(existingThread)
  const stream = useRef(new AbortController())

  const onEvent = useCallback((event: AGUIEvent, seq: number) => {
    current.current = reduce(current.current, event, seq)
    setChat(current.current)
  }, [])

  const report = useCallback(
    (err: unknown) => {
      if (err instanceof BridgeError && err.status === 401) return onExpired()
      if (err instanceof BridgeError && err.code === 'unknown_thread') {
        current.current = { ...current.current, running: false, approval: null }
        setChat(current.current)
        return setNotice(t('ended'))
      }
      setNotice(err instanceof BridgeError && err.status > 0 ? err.message : t('unreachable'))
    },
    [onExpired],
  )

  /** Reads the log from where we are until the run is over, reconnecting as often as needed. */
  const follow = useCallback(
    async (signal: AbortSignal) => {
      do {
        try {
          const res = await client.events(thread.current!, current.current.seq, signal)
          setOffline(false)
          await readEvents(res, onEvent)
          if (!current.current.running) return
        } catch (err) {
          if (signal.aborted) return
          setOffline(false)
          if (err instanceof BridgeError && err.status > 0) return report(err)
        }
        setOffline(true)
        await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
      } while (!signal.aborted)
    },
    [client, onEvent, report],
  )

  useEffect(() => {
    const abort = new AbortController()
    stream.current = abort
    if (thread.current) void follow(abort.signal)
    return () => abort.abort()
  }, [follow])

  const run = useCallback(
    async (input: object): Promise<boolean> => {
      const { signal } = stream.current
      setNotice(null)
      let res: Response
      try {
        thread.current ??= uid('t')
        res = await client.run(agentId, { threadId: thread.current, runId: uid('r'), messages: [], tools: [], context: [], ...input }, signal)
      } catch (err) {
        if (signal.aborted) return false
        report(err)
        // Another tab, or an answer whose reply got lost, moved the conversation on: catch up
        if (err instanceof BridgeError && err.status === 409) void follow(signal)
        return false
      }
      void readEvents(res, onEvent)
        .catch(() => {})
        .then(() => {
          if (!signal.aborted && current.current.running) void follow(signal)
        })
      return true
    },
    [agentId, client, follow, onEvent, report],
  )

  return {
    chat,
    offline,
    notice,
    send: (text) => run({ messages: [{ id: uid('u'), role: 'user', content: text }] }),
    answer: (optionId) => {
      const { approval } = current.current
      if (approval) void run({ resume: [{ interruptId: approval.id, status: 'resolved', payload: { optionId } }] })
    },
    stop: () => {
      if (!thread.current) return
      client.cancel(thread.current).then(
        // While an approval was waiting no stream is open, so fetch how it ended
        () => current.current.approval && void follow(stream.current.signal),
        report,
      )
    },
    reset: () => {
      stream.current.abort()
      stream.current = new AbortController()
      if (thread.current) client.remove(thread.current).catch(() => {})
      thread.current = undefined
      current.current = emptyChat
      setChat(emptyChat)
      setNotice(null)
      setOffline(false)
    },
  }
}
