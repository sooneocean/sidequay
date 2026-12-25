import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { delimiter, dirname, join } from 'node:path'

export interface AgentSpec {
  id: string
  name: string
  /** ACP session mode in which the agent asks before every change. Sessions are forced into it. */
  askMode: string
  /** Shown when the agent rejects a session because nobody is signed in. */
  loginHint: string
  /** Throws a user-facing message when the agent cannot run on this machine. */
  launch(): { command: string; args: string[]; env?: Record<string, string> }
}

export class AgentUnavailableError extends Error {}

export function findOnPath(name: string, path = process.env.PATH ?? ''): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!dir) continue
    const file = join(dir, name)
    try {
      accessSync(file, constants.X_OK)
      if (statSync(file).isFile()) return file
    } catch {
      // not here
    }
  }
  return undefined
}

function installed(name: string, install: string): string {
  const file = findOnPath(name)
  if (!file) throw new AgentUnavailableError(`"${name}" was not found on PATH. ${install}`)
  return file
}

function claudeAdapter(): string {
  const manifest = createRequire(import.meta.url).resolve('@agentclientprotocol/claude-agent-acp/package.json')
  const { bin } = JSON.parse(readFileSync(manifest, 'utf8')) as { bin: Record<string, string> }
  return join(dirname(manifest), bin['claude-agent-acp']!)
}

export const builtinAgents: AgentSpec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    askMode: 'default',
    loginHint: 'Run `claude` in a terminal and sign in, then try again.',
    // The adapter drives the Claude Code that is already installed and signed in; it never sees a login of ours.
    launch: () => ({
      command: process.execPath,
      args: [claudeAdapter()],
      env: { CLAUDE_CODE_EXECUTABLE: process.env.CLAUDE_CODE_EXECUTABLE ?? installed('claude', 'Install Claude Code first.') },
    }),
  },
  {
    id: 'agy',
    name: 'Antigravity',
    askMode: 'default',
    loginHint: 'Run `agy login` in a terminal, then try again.',
    launch: () => ({ command: installed('agy', 'Install the Antigravity CLI first.'), args: ['acp', '--process-per-session'] }),
  },
]
