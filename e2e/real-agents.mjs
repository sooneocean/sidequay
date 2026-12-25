// Drives the built page in Chrome against the real, signed-in CLIs. Uses a little of your quota.
// Do not run it at the same time as public-page.mjs: two `wrangler dev` in one folder get in each other's way.
//   node e2e/real-agents.mjs [web-url]     default: starts `wrangler dev` on port 8788
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

const root = join(import.meta.dirname, '..')
const shots = join(root, 'test-results')
mkdirSync(shots, { recursive: true })
const web = process.argv[2] ?? 'http://localhost:8788'
// Not in the system temp folder: agy does not ask there
const project = mkdtempSync(join(shots, 'project-'))
writeFileSync(join(project, 'note.txt'), 'the magic word is papaya\n')
const children = []
const run = (cmd, args, cwd) => {
  const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let out = ''
  child.stdout.on('data', (d) => (out += d))
  child.stderr.on('data', (d) => (out += d))
  return () => out
}
const until = async (what, check, ms = 40_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 150))) {
    const value = await check()
    if (value) return value
  }
  throw new Error(`Timed out: ${what}`)
}
const assert = (ok, what) => {
  if (!ok) throw new Error(`Failed: ${what}`)
  console.log(`  ok  ${what}`)
}

let browser
let failed = false
try {
  if (!process.argv[2]) {
    const server = run('npx', ['wrangler', 'dev', '--port', '8788', '--inspector-port', '0'], join(root, 'apps/web'))
    await until('wrangler dev', () => fetch(web).then((r) => r.ok, () => false), 20_000).catch((err) => {
      throw new Error(`${err.message}\n${server()}`)
    })
  }
  const output = run(process.execPath, [join(root, 'packages/bridge/dist/cli.js'), '--cwd', project, '--web', web, '--port', '4399'])
  const link = await until('bridge link', () => /https?:\S+#\S+/.exec(output())?.[0], 10_000)
  browser = await chromium.launch({ channel: 'chrome' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, locale: process.env.UI_LOCALE ?? 'zh-TW' })
  const page = await context.newPage()
  const problems = []
  page.on('console', (m) => m.type() === 'error' && problems.push(m.text()))
  page.on('pageerror', (e) => problems.push(String(e)))
  await page.goto(link)
  await page.locator('.dock').nth(1).waitFor()
  assert(!page.url().includes('token'), 'the token is gone from the address bar')

  const dock = (name) => page.getByRole('region', { name, exact: true })
  // Type and click in one dock at a time: they share one keyboard and one mouse
  const send = async (name, text) => {
    await dock(name).locator('textarea').fill(text)
    await dock(name).locator('textarea').press('Enter')
  }
  const approval = (name) => dock(name).locator('.approval')
  const agents = [['Claude Code', 'claude.txt'], ['Antigravity', 'agy.txt']]

  for (const [name, file] of agents) await send(name, `Read note.txt, then create a file named ${file} that contains only the magic word. Reply with one short sentence.`)
  await Promise.all(agents.map(([name]) => approval(name).waitFor({ timeout: 40_000 })))
  for (const [name, file] of agents) assert(!existsSync(join(project, file)), `${name} waits before it writes`)
  await page.screenshot({ path: join(shots, 'approval.png') })

  await page.reload()
  await Promise.all(agents.map(([name]) => approval(name).waitFor({ timeout: 10_000 })))
  assert(true, 'both approvals are still there after a reload')

  for (const [name] of agents) await approval(name).locator('button.primary').click()
  await Promise.all(agents.map(([name]) => dock(name).locator('.composer button[type=submit]').waitFor({ timeout: 40_000 })))
  for (const [name, file] of agents) assert(existsSync(join(project, file)) && readFileSync(join(project, file), 'utf8').trim() === 'papaya', `${name} wrote the file after approval`)
  for (const [, file] of agents) assert(await page.locator('.changes summary', { hasText: file }).isVisible(), `${file} is listed under changes`)
  await page.screenshot({ path: join(shots, 'done.png') })

  for (const [name, file] of agents) await send(name, `Create a file named no-${file} that contains the word no. If it is refused, do not try another way; just say so.`)
  await Promise.all(agents.map(([name]) => approval(name).waitFor({ timeout: 40_000 })))
  for (const [name] of agents) await approval(name).locator('.answers button').last().click()
  await Promise.all(
    agents.map(async ([name, file]) => {
      await dock(name).locator('.composer button[type=submit]').waitFor({ timeout: 40_000 })
      assert(!existsSync(join(project, `no-${file}`)), `${name} respects a rejection`)
    }),
  )

  for (const [name] of agents) await send(name, 'Write a 2000 word story about a lighthouse, directly in the chat. Use no tools.')
  for (const [name] of agents) {
    await until(`${name} starts to write`, async () => (await dock(name).locator('.text').last().innerText()).length > 60)
    await dock(name).locator('.composer button').click()
  }
  await Promise.all(
    agents.map(async ([name]) => {
      await dock(name).locator('.log > p.fine').waitFor({ timeout: 15_000 })
      assert(true, `${name} stops when asked`)
    }),
  )
  await page.screenshot({ path: join(shots, 'stopped.png') })
  assert(problems.length === 0, `no errors in the browser console ${problems.join(' | ')}`)
  if (/@[\w-]+\.\w/.test(output())) throw new Error('The bridge printed something that looks like an e-mail address')
} catch (err) {
  failed = true
  console.error(String(err))
  await browser?.contexts()[0]?.pages()[0]?.screenshot({ path: join(shots, 'failure.png') }).catch(() => {})
} finally {
  await browser?.close()
  for (const child of children) child.kill('SIGTERM')
  rmSync(project, { recursive: true, force: true })
  setTimeout(() => process.exit(failed ? 1 : 0), 4000)
}
