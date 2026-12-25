import { useCallback, useEffect, useMemo, useState } from 'react'
import { BridgeClient, BridgeError, type BridgeInfo, forgetLink, type Link, saveLink, takeLink } from './bridge.ts'
import { Changes } from './Changes.tsx'
import { type Change, changesOf } from './chat.ts'
import { Connect } from './Connect.tsx'
import { Dock } from './Dock.tsx'
import { t } from './i18n.ts'

export function App() {
  const [link, setLink] = useState<Link | null>(takeLink)
  const [info, setInfo] = useState<BridgeInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const client = useMemo(() => link && new BridgeClient(link), [link])

  // A link opened in a tab that already shows the dock only changes the hash
  useEffect(() => {
    const onHash = () => {
      const next = takeLink()
      if (next) setLink(next)
    }
    addEventListener('hashchange', onHash)
    return () => removeEventListener('hashchange', onHash)
  }, [])

  const expire = useCallback(() => {
    forgetLink()
    setLink(null)
    setInfo(null)
    setError(t('expired'))
  }, [])

  useEffect(() => {
    if (!client) return
    let stale = false
    setInfo(null)
    setError(null)
    client.info().then(
      (next) => !stale && setInfo(next),
      (err: unknown) => {
        if (stale) return
        if (err instanceof BridgeError && err.status === 401) expire()
        else setError(err instanceof BridgeError && err.status > 0 ? err.message : t('unreachable'))
      },
    )
    return () => {
      stale = true
    }
  }, [client, attempt, expire])

  if (!client || !info)
    return (
      <Connect
        busy={client !== null && !error}
        error={error}
        onRetry={client ? () => setAttempt((n) => n + 1) : undefined}
        onLink={(next) => {
          saveLink(next)
          setLink(next)
        }}
      />
    )
  return <Workspace key={`${link!.port}_${link!.token}`} client={client} info={info} onExpired={expire} />
}

function Workspace({ client, info, onExpired }: { client: BridgeClient; info: BridgeInfo; onExpired: () => void }) {
  const usable = info.agents.filter((agent) => agent.available)
  const [shown, setShown] = useState(() => new Set(usable.map((agent) => agent.id)))
  const [tab, setTab] = useState(usable[0]?.id ?? 'changes')
  const [changes, setChanges] = useState<Record<string, Change[]>>({})
  const folder = info.cwd.split('/').at(-1) || info.cwd
  const all = Object.values(changes).flat()

  return (
    <div className="app">
      <header className="bar">
        <h1>Sidequay</h1>
        <p className="folder" title={info.cwd}>
          {t('folder')} <code>{folder}</code>
        </p>
        <nav className="switches" aria-label="Agents">
          {info.agents.map((agent) => (
            <button
              key={agent.id}
              type="button"
              aria-pressed={shown.has(agent.id)}
              aria-label={`${t(shown.has(agent.id) ? 'hide' : 'show')} ${agent.name}`}
              disabled={!agent.available}
              title={agent.available ? undefined : `${t('unavailable')}: ${agent.reason ?? ''}`}
              onClick={() =>
                setShown((prev) => {
                  const next = new Set(prev)
                  if (!next.delete(agent.id)) next.add(agent.id)
                  return next
                })
              }
            >
              {agent.name}
            </button>
          ))}
        </nav>
      </header>
      <nav className="tabs">
        {usable.map((agent) => (
          <button key={agent.id} type="button" aria-pressed={tab === agent.id} onClick={() => setTab(agent.id)}>
            {agent.name}
          </button>
        ))}
        <button type="button" aria-pressed={tab === 'changes'} onClick={() => setTab('changes')}>
          {t('changes')} {all.length > 0 && all.length}
        </button>
      </nav>
      <main className="panels">
        <Changes changes={all} cwd={info.cwd} active={tab === 'changes'} />
        {usable.map((agent) => (
          // Hidden docks stay mounted: their agent may still be working
          <Dock
            key={agent.id}
            client={client}
            agent={agent}
            folder={folder}
            cwd={info.cwd}
            threadId={info.threads.findLast((thread) => thread.agentId === agent.id)?.id}
            hidden={!shown.has(agent.id)}
            active={tab === agent.id}
            onExpired={onExpired}
            onChanges={(chat) => setChanges((prev) => ({ ...prev, [agent.id]: changesOf(chat, agent.name) }))}
          />
        ))}
      </main>
    </div>
  )
}
