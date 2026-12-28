// The built site, as Cloudflare serves it, with the real bridge command and stand-ins for the agents, in Chrome.
// Chrome is told to treat the locally served page as public, so its permission for local access applies.
import { spawn, execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { chromium } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const shots = join(root, 'test-results')
const web = 'http://localhost:8789'
const work = realpathSync(mkdtempSync(join(tmpdir(), 'sidequay-e2e-')))
const project = join(work, 'project')
const children = []
const run = (cmd, args, options) => {
  const child = spawn(cmd, args, { ...options, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  children.push(child)
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  return () => out
}
const until = async (what, check, ms = 20_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`Timed out: ${what}`)
}
let failed = false
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${ok ? '' : ` ${detail}`}`)
  if (!ok) failed = true
}

mkdirSync(shots, { recursive: true })
mkdirSync(project)
mkdirSync(join(work, 'bin'))
for (const name of ['claude', 'agy']) {
  const file = join(work, 'bin', name)
  writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${join(root, 'packages/bridge/test/fake-agent.mjs')}" "$@"\n`)
  chmodSync(file, 0o755)
}
execFileSync('git', ['init', '-q'], { cwd: project })

let browser
try {
  run('npx', ['wrangler', 'dev', '--port', '8789', '--inspector-port', '0'], { cwd: join(root, 'apps/web') })
  const bridge = run(process.execPath, [join(root, 'packages/bridge/dist/cli.js'), '--cwd', project, '--web', `${web}/app/`, '--port', '4398'], {
    env: { ...process.env, PATH: join(work, 'bin') + delimiter + process.env.PATH },
  })
  const [link] = await Promise.all([until('bridge', () => /https?:\S+#\S+/.exec(bridge())?.[0]), until('site', () => fetch(web).then((r) => r.ok, () => false))])
  browser = await chromium.launch({ channel: 'chrome', args: ['--ip-address-space-overrides=127.0.0.1:8789=public,[::1]:8789=public'] })
  console.log('Chrome', browser.version())

  const visit = async (url, { allowed = false, ...options } = {}) => {
    const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 }, ...options })
    const page = await context.newPage()
    const problems = []
    page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
    page.on('pageerror', (err) => problems.push(String(err)))
    if (allowed) {
      // Playwright does not know this permission yet, so set it through Chrome's own protocol
      const target = await (await context.newCDPSession(page)).send('Target.getTargetInfo')
      const cdp = await browser.newBrowserCDPSession()
      await cdp.send('Browser.setPermission', { permission: { name: 'loopback-network' }, setting: 'granted', origin: web, browserContextId: target.targetInfo.browserContextId })
    }
    await page.goto(url)
    return { page, problems, done: () => context.close() }
  }
  const dock = (page, name) => page.getByRole('region', { name, exact: true })
  const status = (page, name, text) => dock(page, name).getByRole('status').first().filter({ hasText: text }).waitFor({ timeout: 10_000 })
  const screen = (page, name, text) => dock(page, name).locator('.xterm-rows').filter({ hasText: text }).waitFor({ timeout: 10_000 })
  const type = async (page, name, text) => {
    await dock(page, name).locator('.xterm-screen').click()
    await page.keyboard.type(text)
    await page.keyboard.press('Enter')
  }

  const frontPage = async () => {
    const { page, problems, done } = await visit(web)
    await screen(page, 'Demo agent A', 'Free shipping')
    await type(page, 'Demo agent A', '')
    await status(page, 'Demo agent A', 'Needs your answer')
    check('demo: nothing changes before the answer', (await page.locator('.changes details').count()) === 0)
    await page.keyboard.press('y')
    await page.locator('.changes details', { hasText: 'src/price.ts' }).waitFor()
    await status(page, 'Demo agent A', 'Ready')
    await page.screenshot({ path: join(shots, 'front-page.png'), fullPage: true })
    check('demo: plays through an approval', true)
    check('front page: no errors, nothing blocked by the security policy', problems.length === 0, [...new Set(problems)].slice(0, 5).join('\n'))
    await done()
  }

  const small = async () => {
    const { page, done } = await visit(web, { viewport: { width: 390, height: 844 }, locale: 'zh-TW' })
    await page.locator('.xterm-rows').first().filter({ hasText: '示範' }).waitFor({ state: 'attached' })
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)
    await page.screenshot({ path: join(shots, 'front-page-phone.png'), fullPage: true })
    check('phone: fits the width, in Chinese', overflow <= 0, `${overflow}px too wide`)
    await done()
  }

  const refused = async () => {
    const { page, done } = await visit(link)
    await page.locator('.connect .notice').waitFor({ timeout: 10_000 })
    check('without permission: blocked, with instructions', true)
    await done()
  }

  const app = async () => {
    // Also covers a bridge that was started with the bare address of the site
    const { page, problems, done } = await visit(link.replace('/app/', '/'), { allowed: true })
    await page.waitForURL(`${web}/app/`)
    check('app: the token leaves the address bar', !page.url().includes('token'))
    for (const name of ['Claude Code', 'Antigravity']) {
      await page.getByRole('button', { name: `Start ${name}` }).click()
      await screen(page, name, 'ready')
    }
    await type(page, 'Claude Code', 'write hello.txt')
    await status(page, 'Claude Code', 'Needs your answer')
    check('app: no file before the answer', !existsSync(join(project, 'hello.txt')))
    await type(page, 'Claude Code', 'y')
    await status(page, 'Claude Code', 'Ready')
    await page.locator('.changes details', { hasText: 'hello.txt' }).waitFor()
    check('app: approved in the terminal, then listed under changes', existsSync(join(project, 'hello.txt')))
    await type(page, 'Antigravity', '你好')
    await screen(page, 'Antigravity', 'you said: 你好')
    await type(page, 'Antigravity', 'later')
    await page.reload()
    await screen(page, 'Antigravity', 'done later')
    await screen(page, 'Claude Code', 'wrote hello.txt')
    check('app: both sessions survive a reload', true)
    await page.screenshot({ path: join(shots, 'app.png') })
    await type(page, 'Antigravity', 'exit 3')
    await dock(page, 'Antigravity').getByText('exit code 3').waitFor()
    await dock(page, 'Antigravity').getByRole('button', { name: 'Clear' }).click()
    await page.getByRole('button', { name: 'Start Antigravity' }).waitFor()
    await dock(page, 'Claude Code').getByRole('button', { name: 'End' }).click()
    await dock(page, 'Claude Code').getByRole('alertdialog').getByRole('button', { name: 'End' }).click()
    await page.getByRole('button', { name: 'Start Claude Code' }).waitFor()
    check('app: ended sessions can be started again', true)
    check('app: no errors, nothing blocked by the security policy', problems.length === 0, [...new Set(problems)].slice(0, 5).join('\n'))
    await done()
  }

  for (const result of await Promise.allSettled([frontPage(), small(), refused(), app()])) if (result.status === 'rejected') check('scenario', false, String(result.reason))
  if (failed) for (const [i, page] of browser.contexts().flatMap((c) => c.pages()).entries()) await page.screenshot({ path: join(shots, `failure-${i}.png`) })
} catch (err) {
  check('setup', false, String(err))
} finally {
  await browser?.close()
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGTERM')
    } catch {
      // already gone
    }
  }
  setTimeout(() => {
    rmSync(work, { recursive: true, force: true })
    process.exit(failed ? 1 : 0)
  }, 1500)
}
