import { version } from '../package.json'

export const REPO = 'https://github.com/sooneocean/sidequay'
const OFFICIAL = 'https://sidequay.sooneocean.workers.dev'

/** The command that starts the bridge for this copy of the page. The version is fixed, so both always fit together. */
export function bridgeCommand(origin = location.origin): string {
  const web = `${origin}/app/`
  if (/^http:\/\/(localhost|127\.0\.0\.1)(:|$)/.test(origin)) return `npm start -- --cwd /path/to/project --web ${web}`
  const run = `npx -y ${REPO}/releases/download/v${version}/sidequay.tgz`
  return origin === OFFICIAL ? run : `${run} --web ${web}`
}
