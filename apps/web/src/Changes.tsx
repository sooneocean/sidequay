import { useEffect, useState } from 'react'
import type { Backend, Changes as ChangeList } from './backend.ts'
import { t } from './i18n.ts'

const POLL_MS = 4000
const OPEN_AT_MOST = 8

/** Changes since the last commit. Asks again regularly while someone is looking, and whenever `trigger` changes. */
export function useChanges(backend: Backend, trigger: number): ChangeList | null {
  const [changes, setChanges] = useState<ChangeList | null>(null)
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const look = async () => {
      if (!document.hidden) {
        // The docks report a lost bridge; the last known list stays
        const next = await backend.changes().catch(() => null)
        if (stopped) return
        if (next) setChanges((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
      }
      timer = setTimeout(look, POLL_MS)
    }
    void look()
    return () => {
      stopped = true
      clearTimeout(timer)
    }
  }, [backend, trigger])
  return changes
}

export function Changes({ changes, hidden, active }: { changes: ChangeList | null; hidden: boolean; active: boolean }) {
  const files = changes?.files ?? []
  return (
    <section className={`changes${active ? ' active' : ''}`} aria-label={t('changes')} hidden={hidden}>
      <h2>{t('changes')}</h2>
      {changes && files.length === 0 && <p className="fine">{t(changes.git ? 'noChanges' : 'noGit')}</p>}
      {files.map(({ path, status, patch }) => (
        <details key={path} open={files.length <= OPEN_AT_MOST}>
          <summary>
            <code>{path}</code> <span className="fine">{t(status)}</span>
          </summary>
          {patch === null ? <p className="fine">{t('notShown')}</p> : patch !== '' && <Patch text={patch} />}
        </details>
      ))}
      {changes?.truncated && <p className="fine">{t('truncated')}</p>}
    </section>
  )
}

const kinds: Record<string, string> = { '+': 'add', '-': 'del', '@': 'gap', '\\': 'gap' }

function Patch({ text }: { text: string }) {
  return (
    <pre className="diff" tabIndex={0}>
      {text.split('\n').map((line, i) => (
        <span key={i} className={kinds[line[0] ?? '']}>
          {line}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}
