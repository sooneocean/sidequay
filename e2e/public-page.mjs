// Checks Chrome's Local Network Access permission: a public page may reach 127.0.0.1 only after the user allows it.
// Chrome is told to treat the locally served page as public. No agent is started.
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const web = 'http://localhost:8789'
const children = []
const run = (cmd, args, cwd) => {
  const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  return () => out
}
const until = async (check) => {
  for (let i = 0; i < 150; i++, await new Promise((r) => setTimeout(r, 200))) {
    const value = await check()
    if (value) return value
  }
  throw new Error('Timed out')
}
let failed = false
let browser
try {
  run('npx', ['wrangler', 'dev', '--port', '8789', '--inspector-port', '0'], join(root, 'apps/web'))
  const output = run(process.execPath, [join(root, 'packages/bridge/dist/cli.js'), '--cwd', root, '--web', web, '--port', '4398'])
  await until(() => fetch(web).then((r) => r.ok, () => false))
  const link = await until(() => /https?:\S+#\S+/.exec(output())?.[0])
  browser = await chromium.launch({ channel: 'chrome', args: ['--ip-address-space-overrides=127.0.0.1:8789=public,[::1]:8789=public'] })
  console.log('Chrome', browser.version())
  for (const allowed of [false, true]) {
    const context = await browser.newContext({ locale: 'en-US' })
    const page = await context.newPage()
    if (allowed) {
      // Playwright does not know this permission yet, so set it through Chrome's own protocol
      const target = await (await context.newCDPSession(page)).send('Target.getTargetInfo')
      const cdp = await browser.newBrowserCDPSession()
      await cdp.send('Browser.setPermission', { permission: { name: 'loopback-network' }, setting: 'granted', origin: web, browserContextId: target.targetInfo.browserContextId })
    }
    await page.goto(link)
    const result = await Promise.race([
      page.locator('.dock').first().waitFor({ timeout: 8000 }).then(() => 'connected'),
      page.locator('.connect .notice').waitFor({ timeout: 8000 }).then(() => 'blocked, with instructions'),
    ]).catch(() => 'no answer (prompt is open)')
    console.log(`${allowed ? 'permission granted' : 'permission not granted'}: ${result}`)
    if (allowed !== (result === 'connected')) failed = true
    await context.close()
  }
} catch (err) {
  failed = true
  console.error(String(err))
} finally {
  await browser?.close()
  for (const child of children) child.kill('SIGTERM')
  setTimeout(() => process.exit(failed ? 1 : 0), 1500)
}
