import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'
import { version as bridgeVersion } from '../../../packages/bridge/package.json'
import { PROTOCOL as BRIDGE_PROTOCOL, VERSION as BRIDGE_CONSTANT } from '../../../packages/bridge/src/version.ts'
import type { SessionState } from '../src/backend.ts'
import { parseLink, PROTOCOL } from '../src/bridge.ts'
import { bridgeCommand } from '../src/command.ts'
import { DemoBackend } from '../src/demo.ts'
import { version } from '../package.json'

it('offers the bridge version that fits this page', () => {
  expect([bridgeVersion, BRIDGE_CONSTANT, BRIDGE_PROTOCOL]).toEqual([version, version, PROTOCOL])
  const cli = readFileSync(new URL('../../../packages/bridge/src/cli.ts', import.meta.url), 'utf8')
  const official = /DEFAULT_WEB = '(.*)\/app\/'/.exec(cli)![1]!
  const url = `https://github.com/sooneocean/sidequay/releases/download/v${version}/sidequay.tgz`
  expect(bridgeCommand(official)).toBe(`npx -y ${url}`)
  expect(bridgeCommand('https://my.example')).toBe(`npx -y ${url} --web https://my.example/app/`)
  expect(bridgeCommand('http://localhost:5173')).toContain('npm start')
  expect(bridgeCommand('http://localhost.example')).toContain('npx')
})

it('reads links from the terminal and refuses anything else', () => {
  const token = 'a'.repeat(43)
  expect(parseLink(`https://x.example/app/#port=4319&token=${token}`)).toEqual({ port: 4319, token })
  for (const bad of ['', '#port=4319', `#port=0&token=${token}`, `#port=70000&token=${token}`, '#port=4319&token=short', `#port=4319&token=${'a'.repeat(30)}%2Fx`]) expect(parseLink(bad)).toBeNull()
})

it('plays the demo through a refusal and an approval', async () => {
  vi.useFakeTimers()
  try {
    const demo = new DemoBackend()
    const states: SessionState[] = []
    let output = ''
    const type = async (text: string) => {
      link.send(new TextEncoder().encode(text))
      await vi.runAllTimersAsync()
    }
    const link = demo.attach('demo-a', { screen: () => {}, output: (data) => (output += data), state: (state) => states.push(state), link: () => {} })
    await vi.runAllTimersAsync()
    await type('hi\x7f\x7f\x7f\r')
    await type('n')
    expect((await demo.changes()).files).toEqual([])
    await type('\r')
    expect((await demo.changes()).files).toEqual([])
    await type('y')
    expect((await demo.changes()).files.map(({ path }) => path)).toEqual(['src/price.ts'])
    expect(states).toEqual(['idle', 'working', 'waiting', 'working', 'idle', 'working', 'waiting', 'working', 'idle'])
    output = ''
    await type('more\r')
    expect(output).not.toContain('src/price.ts')
  } finally {
    vi.useRealTimers()
  }
})
