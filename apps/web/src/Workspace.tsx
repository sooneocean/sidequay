import { useState } from 'react'
import type { Backend, BridgeInfo } from './backend.ts'
import { Changes, useChanges } from './Changes.tsx'
import { Dock } from './Dock.tsx'
import { t } from './i18n.ts'

const CHANGES = 'changes'

export function Workspace({ backend, info, onExpired }: { backend: Backend; info: BridgeInfo; onExpired: () => void }) {
  const usable = info.agents.filter((agent) => agent.available)
  const [shown, setShown] = useState(() => new Set([CHANGES, ...usable.map((agent) => agent.id)]))
  const [tab, setTab] = useState(usable[0]?.id ?? CHANGES)
  const [activity, setActivity] = useState(0)
  const changes = useChanges(backend, activity)
  const folder = info.cwd.split('/').at(-1) || info.cwd
  const count = changes?.files.length || ''

  const toggle = (id: string) =>
    setShown((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const panes = [{ id: CHANGES, name: t('changes'), available: true, reason: undefined }, ...info.agents]

  return (
    <div className="app">
      <header className="bar">
        <a className="brand" href="/">
          Sidequay
        </a>
        <p className="folder" title={info.cwd}>
          {t('folder')} <code>{folder}</code>
        </p>
        <nav className="switches" aria-label={t('panes')}>
          {panes.map(({ id, name, available, reason }) => (
            <button
              key={id}
              type="button"
              aria-pressed={shown.has(id)}
              aria-label={`${t(shown.has(id) ? 'hide' : 'show')} ${name}`}
              disabled={!available}
              title={available ? undefined : `${t('unavailable')}: ${reason ?? ''}`}
              onClick={() => toggle(id)}
            >
              {name} {id === CHANGES && count}
            </button>
          ))}
        </nav>
      </header>
      <nav className="tabs" aria-label={t('panes')}>
        {panes
          .filter(({ available }) => available)
          .map(({ id, name }) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>
              {name} {id === CHANGES && count}
            </button>
          ))}
      </nav>
      <main className="panels">
        <Changes changes={changes} hidden={!shown.has(CHANGES)} active={tab === CHANGES} />
        {usable.length === 0 && <p className="none">{t('noAgents')}</p>}
        {usable.map((agent) => (
          // Hidden docks stay mounted: their agent may still be working
          <Dock
            key={agent.id}
            backend={backend}
            agent={agent}
            folder={folder}
            sessionId={info.sessions.findLast((session) => session.agentId === agent.id)?.id}
            hidden={!shown.has(agent.id)}
            active={tab === agent.id}
            onExpired={onExpired}
            onActivity={() => setActivity((n) => n + 1)}
          />
        ))}
      </main>
    </div>
  )
}
