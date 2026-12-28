import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BridgeInfo } from './backend.ts'
import { BridgeClient, BridgeError, forgetLink, type Link, PROTOCOL, saveLink, takeLink } from './bridge.ts'
import { Connect } from './Connect.tsx'
import { t } from './i18n.ts'
import { Workspace } from './Workspace.tsx'

export function App() {
  const [link, setLink] = useState<Link | null>(takeLink)
  const [info, setInfo] = useState<BridgeInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const client = useMemo(() => link && new BridgeClient(link), [link])

  // A link opened in a tab that already shows the workspace only changes the hash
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
      (next) => {
        if (stale) return
        // The page updates itself, the bridge does not
        if (next.protocol === PROTOCOL) setInfo(next)
        else setError(t('otherVersion', { version: next.version }))
      },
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
  return <Workspace key={`${link!.port}_${link!.token}`} backend={client} info={info} onExpired={expire} />
}
