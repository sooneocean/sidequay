import type { Backend, BridgeInfo, Changes, FileChange, SessionState, TerminalEvents, TerminalLink } from './backend.ts'
import { lang } from './i18n.ts'

const zh = lang !== 'en'
const BOLD = '\x1b[1m'
const DIM = '\x1b[2m'
const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const OFF = '\x1b[0m'

interface Role {
  id: string
  name: string
  suggestion: string
  steps: string[]
  change: FileChange
  done: string
}

const roles: Role[] = [
  {
    id: 'demo-a',
    name: zh ? '示範 agent A' : 'Demo agent A',
    suggestion: zh ? '滿 500 元免運費' : 'Free shipping from 500',
    steps: zh ? ['讀取 src/price.ts', '運費目前固定是 60 元'] : ['Reading src/price.ts', 'Shipping is always 60 right now'],
    change: {
      path: 'src/price.ts',
      status: 'modified',
      patch: ['@@ -4,4 +4,5 @@', ' export function total(items: Item[]) {', '   const sum = items.reduce((n, item) => n + item.price, 0)', '-  return sum + 60', '+  const shipping = sum >= 500 ? 0 : 60', '+  return sum + shipping', ' }'].join('\n'),
    },
    done: zh ? '改好了。滿 500 元不再加運費。' : 'Done. Orders from 500 ship for free.',
  },
  {
    id: 'demo-b',
    name: zh ? '示範 agent B' : 'Demo agent B',
    suggestion: zh ? '幫運費規則寫測試' : 'Write tests for the shipping rule',
    steps: zh ? ['尋找現有測試', '還沒有測試檔，準備新增一個'] : ['Looking for existing tests', 'There are none yet, so I will add a file'],
    change: {
      path: 'test/price.test.ts',
      status: 'untracked',
      patch: ['@@ -0,0 +1,5 @@', "+import { total } from '../src/price'", '+', "+it('ships for free from 500', () => {", '+  expect(total([{ price: 500 }])).toBe(500)', '+})'].join('\n'),
    },
    done: zh ? '測試檔已建立。' : 'The test file is in place.',
  },
]

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Plays one agent. There is no AI and no network behind it. */
class DemoSession {
  private log = ''
  private line = ''
  private mode: 'prompt' | 'busy' | 'ask' = 'prompt'
  private state: SessionState = 'idle'
  private finished = false
  private page: TerminalEvents | null = null
  private readonly role: Role
  private readonly onChange: (change: FileChange) => void

  constructor(role: Role, onChange: (change: FileChange) => void) {
    this.role = role
    this.onChange = onChange
    this.print(`${BOLD}${role.name}${OFF}  ${DIM}${zh ? '模擬，沒有連接任何 AI' : 'simulated, no AI behind it'}${OFF}\r\n\r\n`)
    this.print(`${zh ? '試著輸入' : 'Try'}: ${YELLOW}${role.suggestion}${OFF}\r\n${DIM}${zh ? '或點這裡，直接按 Enter' : 'or click here and just press Enter'}${OFF}\r\n\r\n> `)
  }

  attach(events: TerminalEvents): TerminalLink {
    this.page = events
    // Not at once: the terminal is still being set up
    queueMicrotask(() => {
      if (this.page !== events) return
      events.screen({ cols: 80, rows: 24 })
      events.output(this.log)
      events.state(this.state)
      events.link('live')
    })
    return {
      send: (data) => this.input(new TextDecoder().decode(data)),
      resize: () => {},
      close: () => {
        if (this.page === events) this.page = null
      },
    }
  }

  private print(text: string): void {
    this.log += text
    this.page?.output(text)
  }

  private become(state: SessionState): void {
    this.state = state
    this.page?.state(state)
  }

  private input(data: string): void {
    if (data.startsWith('\x1b')) return
    for (const char of data) {
      if (this.mode === 'ask') {
        if (/[yY\r]/.test(char)) void this.answer(true)
        else if (/[nN]/.test(char)) void this.answer(false)
      } else if (this.mode === 'prompt') {
        if (char === '\r') void this.submit()
        else if (char === '\x7f') this.erase()
        else if (char >= ' ') {
          this.line += char
          this.print(char)
        }
      }
    }
  }

  private erase(): void {
    const chars = [...this.line]
    const last = chars.pop()
    if (last === undefined) return
    this.line = chars.join('')
    // Chinese characters take two columns
    this.print(last > '\u2e7f' ? '\b\b  \b\b' : '\b \b')
  }

  private async submit(): Promise<void> {
    if (!this.line) this.print(this.role.suggestion)
    this.line = ''
    this.mode = 'busy'
    this.print('\r\n\r\n')
    if (this.finished) {
      this.print(`${zh ? '示範到這裡結束。安裝後，這裡會是你自己的 agent。' : 'That is all this demo can do. Install it to see your own agents here.'}\r\n\r\n> `)
      this.mode = 'prompt'
      return
    }
    this.become('working')
    for (const step of this.role.steps) {
      await pause(700)
      this.print(`${DIM}·${OFF} ${step}\r\n`)
    }
    await pause(700)
    const { path, patch } = this.role.change
    this.print(`\r\n${BOLD}${zh ? '要修改' : 'Change'} ${path}?${OFF}\r\n`)
    for (const text of patch!.split('\n').slice(1)) this.print(`  ${text.startsWith('+') ? GREEN : text.startsWith('-') ? RED : DIM}${text}${OFF}\r\n`)
    this.print(`\r\n${zh ? '允許嗎？' : 'Allow it?'} ${YELLOW}y${OFF} / ${YELLOW}n${OFF} `)
    this.mode = 'ask'
    this.become('waiting')
  }

  private async answer(yes: boolean): Promise<void> {
    this.mode = 'busy'
    this.print(`${yes ? 'y' : 'n'}\r\n\r\n`)
    this.become('working')
    await pause(500)
    if (yes) {
      this.finished = true
      this.onChange(this.role.change)
    }
    this.print(`${yes ? this.role.done : zh ? '好，什麼都沒改。' : 'All right, nothing was changed.'}\r\n\r\n> `)
    this.mode = 'prompt'
    this.become('idle')
  }
}

export class DemoBackend implements Backend {
  private readonly files: FileChange[] = []
  private readonly sessions = new Map(roles.map((role) => [role.id, this.open(role)]))

  private open(role: Role): DemoSession {
    return new DemoSession(role, (change) => {
      if (!this.files.includes(change)) this.files.push(change)
    })
  }

  readonly known: BridgeInfo = {
    version: 'demo',
    protocol: 0,
    cwd: '/demo/tea-shop',
    agents: roles.map(({ id, name }) => ({ id, name, available: true })),
    sessions: roles.map(({ id }) => ({ id, agentId: id, state: 'idle' })),
  }
  info = async () => this.known
  changes = async (): Promise<Changes> => ({ git: true, files: [...this.files], truncated: false })
  start = async (agentId: string) => {
    this.sessions.set(agentId, this.open(roles.find(({ id }) => id === agentId)!))
    return agentId
  }
  attach = (sessionId: string, events: TerminalEvents) => this.sessions.get(sessionId)!.attach(events)
  end = async () => {}
}
