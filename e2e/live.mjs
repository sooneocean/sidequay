// Checks that a deployed site serves exactly the files in apps/web/dist, with its security headers.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const site = new URL(process.argv[2] ?? 'https://sidequay.sooneocean.workers.dev').origin
const dist = join(import.meta.dirname, '../apps/web/dist')
const paths = readdirSync(dist, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name !== '_headers')
  .map((entry) => join(entry.parentPath, entry.name).slice(dist.length))
const policy = /Content-Security-Policy: (.*)/.exec(readFileSync(join(dist, '_headers'), 'utf8'))[1].trim()

async function problems() {
  const found = await Promise.all(
    paths.map(async (path) => {
      const res = await fetch(site + path.replace(/index\.html$/, ''), { cache: 'no-store' })
      const body = Buffer.from(await res.arrayBuffer())
      if (res.status !== 200) return `${path}: status ${res.status}`
      if (!body.equals(readFileSync(join(dist, path)))) return `${path}: differs from the build`
      if (res.headers.get('content-security-policy') !== policy) return `${path}: wrong Content-Security-Policy`
      if (res.headers.get('x-content-type-options') !== 'nosniff') return `${path}: nosniff is missing`
    }),
  )
  const missing = await fetch(`${site}/no-such-page`)
  if (missing.status !== 404) found.push(`/no-such-page: status ${missing.status}`)
  return found.filter(Boolean)
}

// A new version takes a moment to reach every location
let left = ['not checked']
for (let i = 0; i < 12 && left.length; i++) {
  if (i) await new Promise((r) => setTimeout(r, 5000))
  left = await problems().catch((err) => [String(err)])
}
console.log(left.length ? `FAIL ${site}\n${left.join('\n')}` : `ok   ${site} serves this build (${paths.length} files)`)
process.exit(left.length ? 1 : 0)
