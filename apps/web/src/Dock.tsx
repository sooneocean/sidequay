import { type KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Markdown, { type Components } from 'react-markdown'
import type { AgentInfo, BridgeClient } from './bridge.ts'
import type { Approval, Chat, Item, ToolItem } from './chat.ts'
import { Diff, shortPath } from './Diff.tsx'
import { t } from './i18n.ts'
import { useAgent } from './useAgent.ts'

interface Props {
  client: BridgeClient
  agent: AgentInfo
  folder: string
  cwd: string
  threadId: string | undefined
  hidden: boolean
  active: boolean
  onExpired: () => void
  onChanges: (chat: Chat) => void
}

// Agent output is untrusted: raw HTML is never rendered, and remote images could leak data through their URL
const markdown: Components = {
  img: ({ alt, src }) => <code>{alt || String(src)}</code>,
  a: ({ href, children }) =>
    href && /^https?:/.test(href) ? (
      <a href={href} target="_blank" rel="noreferrer">
        {children}
      </a>
    ) : (
      <code>{children}</code>
    ),
}

export function Dock({ client, agent, folder, cwd, threadId, hidden, active, onExpired, onChanges }: Props) {
  const { chat, offline, notice, send, answer, stop, reset } = useAgent(client, agent.id, threadId, onExpired)
  const [draft, setDraft] = useState('')
  const [ending, setEnding] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const busy = chat.running || chat.approval !== null

  const report = useRef(onChanges)
  report.current = onChanges
  useEffect(() => report.current(chat), [chat])

  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [chat])

  const submit = async () => {
    const text = draft.trim()
    if (!text || busy) return
    pinned.current = true
    setDraft('')
    // Give the text back when the bridge did not take it
    if (!(await send(text))) setDraft((now) => now || text)
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter while composing Chinese or Japanese picks a word; it must not send
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return
    e.preventDefault()
    void submit()
  }

  return (
    <section className={`dock${active ? ' active' : ''}`} aria-label={agent.name} hidden={hidden}>
      <header>
        <h2>{agent.name}</h2>
        <p role="status" className={chat.approval ? 'attention' : ''}>
          {t(chat.approval ? 'waiting' : chat.running ? 'working' : 'idle')}
        </p>
        {chat.items.length > 0 && (
          <button type="button" className="quiet" onClick={() => setEnding(true)}>
            {t('newChat')}
          </button>
        )}
      </header>
      {ending && (
        <div className="confirm" role="alertdialog" aria-label={t('newChat')}>
          <p>{t('newChatConfirm')}</p>
          <button
            type="button"
            className="danger"
            onClick={() => {
              setEnding(false)
              reset()
            }}
          >
            {t('end')}
          </button>
          <button type="button" autoFocus onClick={() => setEnding(false)}>
            {t('keep')}
          </button>
        </div>
      )}
      <div
        className="log"
        ref={scroller}
        onScroll={({ currentTarget: el }) => {
          pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
        }}
      >
        {chat.items.length === 0 && <p className="fine">{t('intro', { folder })}</p>}
        {chat.items.map((item) => (
          <Entry key={`${item.type}_${item.id}`} item={item} cwd={cwd} />
        ))}
      </div>
      {(offline || notice) && (
        <p className="notice" role="status">
          {offline ? t('reconnecting') : notice}
        </p>
      )}
      {chat.approval && <ApprovalCard key={chat.approval.id} agent={agent.name} approval={chat.approval} cwd={cwd} onAnswer={answer} />}
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <textarea rows={2} value={draft} aria-label={t('placeholder', { agent: agent.name })} placeholder={t('placeholder', { agent: agent.name })} onChange={(e) => setDraft(e.target.value)} onKeyDown={onKey} />
        {busy ? (
          <button type="button" onClick={stop}>
            {t('stop')}
          </button>
        ) : (
          <button type="submit" className="primary" disabled={!draft.trim()}>
            {t('send')}
          </button>
        )}
      </form>
    </section>
  )
}

function Entry({ item, cwd }: { item: Item; cwd: string }) {
  switch (item.type) {
    case 'user':
      return <p className="user">{item.text}</p>
    case 'text':
      return (
        <div className="text">
          <Markdown components={markdown}>{item.text}</Markdown>
        </div>
      )
    case 'reasoning':
      return (
        <details className="reasoning">
          <summary>{t('reasoning')}</summary>
          <p>{item.text}</p>
        </details>
      )
    case 'plan':
      return (
        <ul className="plan">
          {item.entries.map((entry, i) => (
            <li key={i} className={entry.status}>
              {entry.content}
            </li>
          ))}
        </ul>
      )
    case 'tool':
      return <Tool tool={item} cwd={cwd} />
    case 'error':
      return (
        <p className="notice" role="alert">
          {item.text}
        </p>
      )
    case 'stopped':
      return <p className="fine">{t('stopped')}</p>
  }
}

function Tool({ tool, cwd }: { tool: ToolItem; cwd: string }) {
  const state = tool.status === 'failed' ? t('failed') : tool.status === 'stopped' ? t('notDone') : ''
  return (
    <details className={`tool ${tool.status}`}>
      <summary>
        <span className="title">{tool.title}</span> {state && <span className="state">{state}</span>}
      </summary>
      {tool.diffs.length === 0 && tool.input && tool.input !== '{}' && <pre>{tool.input}</pre>}
      {tool.diffs.map((diff, i) => (
        <figure key={i}>
          <figcaption>{shortPath(diff.path, cwd)}</figcaption>
          <Diff diff={diff} />
        </figure>
      ))}
      {tool.output && <pre>{tool.output}</pre>}
    </details>
  )
}

function ApprovalCard({ agent, approval, cwd, onAnswer }: { agent: string; approval: Approval; cwd: string; onAnswer: (optionId: string) => void }) {
  return (
    <section className="approval" role="alert">
      <h3>{t('wants', { agent })}</h3>
      <p className="title">{approval.title}</p>
      {approval.diffs.map((diff, i) => (
        <figure key={i}>
          <figcaption>{shortPath(diff.path, cwd)}</figcaption>
          <Diff diff={diff} />
        </figure>
      ))}
      {/* The title can be shortened by the agent, so the exact input is always shown */}
      {approval.diffs.length === 0 && approval.input !== undefined && <pre>{JSON.stringify(approval.input, null, 2)}</pre>}
      <div className="answers">
        {approval.options.map(({ optionId, name, kind }) => (
          <button key={optionId} type="button" className={kind === 'allow_once' ? 'primary' : ''} onClick={() => onAnswer(optionId)}>
            {kind === 'allow_once' ? t('allow') : kind === 'reject_once' ? t('reject') : name}
          </button>
        ))}
      </div>
    </section>
  )
}
