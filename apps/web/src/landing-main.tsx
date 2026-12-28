import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { parseLink } from './bridge.ts'
import { lang } from './i18n.ts'
import { Landing } from './Landing.tsx'
import './styles.css'

// A bridge started with the bare site address prints a link to this page
if (parseLink(location.hash)) location.replace(`/app/${location.hash}`)
else {
  document.documentElement.lang = lang
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <Landing />
    </StrictMode>,
  )
}
