import { useEffect, useRef, useState } from 'react'
import type { AgentInfo, Backend, LinkState, SessionState } from './backend.ts'
import { t } from './i18n.ts'
import { guessSize, Terminal } from './Terminal.tsx'

interface Props {
  backend: Backend
  agent: AgentInfo
  folder: string
  sessionId: string | undefined
  hidden: boolean
  active: boolean
  onExpired: () => void
  /** The agent may have changed files. */
  onActivity: () => void
}

export function Dock({ backend, agent, folder, sessionId: existing, hidden, active, onExpired, onActivity }: Props) {
  const [sessionId, setSessionId] = useState(existing)
  const [state, setState] = useState<SessionState>('open')
  const [exitCode, setExitCode] = useState<number>()
  const [link, setLink] = useState<LinkState>('live')
  const [attempt, setAttempt] = useState(0)
  const [starting, setStarting] = useState(false)
  const [ending, setEnding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const body = useRef<HTMLDivElement>(null)

  const activity = useRef(onActivity)
  activity.current = onActivity
  useEffect(() => activity.current(), [state])

  const failed = (err: unknown) => {
    const { status, message } = err as { status?: number; message: string }
    if (status === 401) onExpired()
    else setError(status ? message : t('unreachable'))
  }
  const start = async () => {
    setStarting(true)
    setError(null)
    try {
      const id = await backend.start(agent.id, guessSize(body.current))
      setState('open')
      setExitCode(undefined)
      setLink('live')
      setSessionId(id)
    } catch (err) {
      failed(err)
    } finally {
      setStarting(false)
    }
  }
  const end = async () => {
    setEnding(false)
    setError(null)
    try {
      if (sessionId) await backend.end(sessionId)
      setSessionId(undefined)
    } catch (err) {
      failed(err)
    }
  }

  const over = state === 'exited' || link === 'gone'
  return (
    <section className={`dock${active ? ' active' : ''}`} aria-label={agent.name} hidden={hidden}>
      <header>
        <h2>{agent.name}</h2>
        <p role="status" className={sessionId && !over && state === 'waiting' ? 'attention' : ''}>
          {sessionId ? t(link === 'gone' ? 'exited' : state) : t('notStarted')}
        </p>
        {sessionId && (
          <button type="button" className="quiet" onClick={() => (over ? void end() : setEnding(true))}>
            {t(over ? 'clear' : 'end')}
          </button>
        )}
      </header>
      {ending && (
        <div className="confirm" role="alertdialog" aria-label={t('end')}>
          <p>{t('endConfirm')}</p>
          <button type="button" className="danger" onClick={() => void end()}>
            {t('end')}
          </button>
          <button type="button" autoFocus onClick={() => setEnding(false)}>
            {t('keep')}
          </button>
        </div>
      )}
      <div className="stage" ref={body}>
        {sessionId ? (
          <Terminal
            key={`${sessionId}_${attempt}`}
            backend={backend}
            sessionId={sessionId}
            label={agent.name}
            onState={(next, code) => {
              setState(next)
              setExitCode(code)
            }}
            onLink={(next) => (next === 'expired' ? onExpired() : setLink(next))}
          />
        ) : (
          <div className="empty">
            <p>{t('intro', { agent: agent.name, folder })}</p>
            <button type="button" className="primary" disabled={starting} onClick={() => void start()}>
              {t('start', { agent: agent.name })}
            </button>
          </div>
        )}
      </div>
      {error && (
        <p className="notice" role="alert">
          {error}
        </p>
      )}
      {sessionId && (over || link !== 'live') && (
        <p className="notice" role="status">
          {link === 'gone' ? t('gone') : state === 'exited' ? t('exitedWith', { code: String(exitCode ?? '?') }) : t(link === 'elsewhere' ? 'elsewhere' : 'reconnecting')}{' '}
          {link === 'elsewhere' && (
            <button
              type="button"
              onClick={() => {
                setLink('live')
                setAttempt((n) => n + 1)
              }}
            >
              {t('useHere')}
            </button>
          )}
        </p>
      )}
    </section>
  )
}
