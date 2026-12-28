// A small terminal program that behaves like an agent. Each typed line is a command.
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'

const { SIDEQUAY_HOOK_SECRET } = process.env
// Started as `claude`, it finds the address where Claude Code would: in the settings it is given
const settings = process.argv[process.argv.indexOf('--settings') + 1]
const HOOK_URL = process.env.HOOK_URL ?? (process.argv.includes('--settings') ? JSON.parse(settings).hooks.Stop[0].hooks[0].url : undefined)
const hook = (event) =>
  HOOK_URL &&
  fetch(HOOK_URL, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SIDEQUAY_HOOK_SECRET}` }, body: JSON.stringify(event) }).then((res) => res.arrayBuffer())
const size = () => `${process.stdout.columns}x${process.stdout.rows}`

process.stdout.write(`\x1b[32mready\x1b[0m ${size()} ${process.cwd()}\n`)
process.stdout.on('resize', () => process.stdout.write(`size ${size()}\n`))

let asking = null
async function command(line) {
  const [name, ...rest] = line.split(' ')
  const text = rest.join(' ')
  if (asking) {
    const file = asking
    asking = null
    if (line === 'y') writeFileSync(file, 'written by the agent\n')
    process.stdout.write(line === 'y' ? `wrote ${file}\n` : 'nothing written\n')
    return hook({ hook_event_name: 'Stop' })
  }
  switch (name) {
    case 'write':
      asking = text
      await hook({ hook_event_name: 'UserPromptSubmit' })
      await hook({ hook_event_name: 'PermissionRequest' })
      return process.stdout.write(`write ${text}? y/n\n`)
    case 'env':
      return process.stdout.write(`${text}=${process.env[text] ?? '(unset)'}\n`)
    case 'later':
      return setTimeout(() => process.stdout.write('done later\n'), 300)
    case 'lines':
      return process.stdout.write(Array.from({ length: Number(text) }, (_, i) => `line ${i + 1}\n`).join(''))
    case 'cursor':
      return process.stdout.write('\x1b[6n')
    case 'child': {
      const child = spawn(process.execPath, ['-e', 'process.on("SIGHUP",()=>{});setInterval(()=>{},1000)'], { stdio: 'ignore' })
      return process.stdout.write(`child ${child.pid}\n`)
    }
    case 'stubborn':
      process.on('SIGHUP', () => {})
      return process.stdout.write('will ignore SIGHUP\n')
    case 'exit':
      return process.exit(Number(text))
    default:
      return process.stdout.write(`you said: ${line}\n`)
  }
}

let typed = ''
process.stdin.setRawMode(true)
process.stdin.setEncoding('utf8')
process.stdin.on('data', async (data) => {
  const report = /\x1b\[(\d+);(\d+)R/.exec(data)
  if (report) return process.stdout.write(`cursor answered\n`)
  for (const char of data) {
    if (char === '\r') {
      const line = typed
      typed = ''
      process.stdout.write('\n')
      await command(line)
    } else {
      typed += char
      process.stdout.write(char)
    }
  }
})
