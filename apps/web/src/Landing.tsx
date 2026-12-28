import { useState } from 'react'
import { bridgeCommand, REPO } from './command.ts'
import { DemoBackend } from './demo.ts'
import { t } from './i18n.ts'
import { Workspace } from './Workspace.tsx'

export function Landing() {
  const [demo] = useState(() => new DemoBackend())
  return (
    <div className="site">
      <header className="top">
        <strong className="brand">Sidequay</strong>
        <nav>
          <a href={REPO}>GitHub</a>
          <a href="/app/">{t('openApp')}</a>
        </nav>
      </header>

      <section className="hero">
        <h1>{t('headline')}</h1>
        <p className="lead">{t('lead')}</p>
        <p className="actions">
          <a className="button primary" href="#install">
            {t('install')}
          </a>
          <a className="button" href="#demo">
            {t('tryDemo')}
          </a>
        </p>
      </section>

      <section id="demo" aria-labelledby="demo-title">
        <h2 id="demo-title">{t('demoTitle')}</h2>
        <p className="fine">{t('demoNote')}</p>
        <div className="frame">
          <Workspace backend={demo} info={demo.known} onExpired={() => {}} />
        </div>
      </section>

      <section id="install">
        <h2>{t('install')}</h2>
        <ol>
          <li>{t('need')}</li>
          <li>
            {t('step1')}
            <pre>{bridgeCommand()}</pre>
          </li>
          <li>{t('stepOpen')}</li>
        </ol>
      </section>

      <section>
        <h2>{t('factsTitle')}</h2>
        <ul>
          <li>{t('factLocal')}</li>
          <li>{t('factOwn')}</li>
          <li>{t('factAsk')}</li>
          <li>{t('factRisk')}</li>
        </ul>
      </section>

      <footer className="fine">
        <p>{t('disclaimer')}</p>
        <p>
          <a href={`${REPO}#security`}>{t('security')}</a> · <a href={`${REPO}/blob/main/LICENSE`}>MIT</a>
        </p>
      </footer>
    </div>
  )
}
