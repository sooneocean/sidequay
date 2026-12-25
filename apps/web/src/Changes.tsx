import type { Change } from './chat.ts'
import { Diff, shortPath } from './Diff.tsx'
import { t } from './i18n.ts'

export function Changes({ changes, cwd, active }: { changes: Change[]; cwd: string; active: boolean }) {
  const files = Map.groupBy(changes, (change) => change.path)
  return (
    <section className={`changes${active ? ' active' : ''}`} aria-label={t('changes')}>
      <h2>{t('changes')}</h2>
      {files.size === 0 && <p className="fine">{t('noChanges')}</p>}
      {[...files].map(([path, edits]) => (
        <details key={path} open>
          <summary>
            <code>{shortPath(path, cwd)}</code>
          </summary>
          {edits.map((edit) => (
            <figure key={edit.id}>
              <figcaption>
                {edit.agent}
                {/* Without the old text it is unknown whether the file existed */}
                {edit.oldText === null && ` · ${t('overwritten')}`}
              </figcaption>
              <Diff diff={edit} />
            </figure>
          ))}
        </details>
      ))}
    </section>
  )
}
