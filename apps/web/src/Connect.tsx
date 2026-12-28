import { type FormEvent, useState } from 'react'
import { type Link, parseLink } from './bridge.ts'
import { bridgeCommand } from './command.ts'
import { t } from './i18n.ts'

interface Props {
  busy: boolean
  error: string | null
  onRetry: (() => void) | undefined
  onLink: (link: Link) => void
}

export function Connect({ busy, error, onRetry, onLink }: Props) {
  const [bad, setBad] = useState(false)
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const link = parseLink(String(new FormData(e.currentTarget).get('link')))
    setBad(!link)
    if (link) onLink(link)
  }
  return (
    <main className="connect">
      <h1>Sidequay</h1>
      <p className="lead">{t('tagline')}</p>
      <div role="status" className={error ? 'notice' : ''}>
        {busy ? t('connecting') : error}
      </div>
      {error && onRetry && (
        <button type="button" onClick={onRetry}>
          {t('retry')}
        </button>
      )}
      {!busy && (
        <section>
          <h2>{t('connectTitle')}</h2>
          <ol>
            <li>
              {t('step1')}
              <pre>{bridgeCommand()}</pre>
            </li>
            <li>
              {t('step2')}
              <form onSubmit={submit}>
                <input name="link" aria-label={t('linkLabel')} aria-invalid={bad} autoComplete="off" spellCheck={false} placeholder={`${location.origin}/app/#port=…&token=…`} />
                <button type="submit" className="primary">
                  {t('connect')}
                </button>
              </form>
              {bad && (
                <p role="alert" className="notice">
                  {t('badLink')}
                </p>
              )}
            </li>
          </ol>
          <p className="fine">{t('privacy')}</p>
        </section>
      )}
    </main>
  )
}
