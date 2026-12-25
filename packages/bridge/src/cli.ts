#!/usr/bin/env node
import { randomBytes } from 'node:crypto'
import { realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { sep } from 'node:path'
import { parseArgs } from 'node:util'
import { Bridge, listen } from './server.ts'
import { VERSION } from './version.ts'

/** Where `npm run dev` serves the page. Pass --web to use a deployed copy. */
const DEFAULT_WEB = 'http://localhost:5173'
const HELP = `Sidequay bridge ${VERSION}

Usage: sidequay [options]

  --cwd <dir>    Folder the agents work in (default: current folder)
  --web <url>    Page that may connect (default: ${DEFAULT_WEB})
  --port <n>     Port on 127.0.0.1 (default: 4319)
  --help         Show this help
  --version      Show the version`

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

function options() {
  try {
    return parseArgs({ options: { cwd: { type: 'string' }, web: { type: 'string' }, port: { type: 'string' }, help: { type: 'boolean' }, version: { type: 'boolean' } } }).values
  } catch (err) {
    return fail(`${(err as Error).message}\n\n${HELP}`)
  }
}

const values = options()
if (values.help) {
  console.log(HELP)
  process.exit(0)
}
if (values.version) {
  console.log(VERSION)
  process.exit(0)
}

const port = Number(values.port ?? 4319)
if (!Number.isInteger(port) || port < 1 || port > 65535) fail('--port must be between 1 and 65535.')
if (!URL.canParse(values.web ?? DEFAULT_WEB)) fail('--web must be a full URL.')
const web = new URL(values.web ?? DEFAULT_WEB)
if (web.protocol !== 'https:' && !(web.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(web.hostname))) fail('--web must use https, or http on localhost.')
let cwd: string
try {
  cwd = realpathSync(values.cwd ?? process.cwd())
  if (!statSync(cwd).isDirectory()) throw new Error()
} catch {
  fail(`--cwd is not a folder: ${values.cwd}`)
}

const token = randomBytes(32).toString('base64url')
const bridge = new Bridge({ token, cwd, origins: [web.origin] })
const server = await listen(bridge, port).catch((err: NodeJS.ErrnoException) => fail(err.code === 'EADDRINUSE' ? `Port ${port} is in use. Pass --port with another number.` : err.message))

// The fragment never leaves the browser, so the page's host does not see the token
web.hash = new URLSearchParams({ port: String(port), token }).toString()
console.log(`Sidequay bridge ${VERSION}\nFolder: ${cwd}\n\nOpen this link. Anyone who has it can use your agents, so do not share it:\n\n  ${web}\n\nPress Ctrl+C to stop.`)
if ((cwd + sep).startsWith(realpathSync(tmpdir()) + sep)) console.warn('\nWarning: Antigravity edits files in the system temp folder without asking. Use another folder to get approvals.')

let stopping = false
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const)
  process.on(signal, () => {
    if (stopping) process.exit(1)
    stopping = true
    bridge.close()
    server.close()
    server.closeAllConnections()
    // Leaves time to end agents that ignore the first signal
    setTimeout(() => process.exit(0), 3500).unref()
  })
