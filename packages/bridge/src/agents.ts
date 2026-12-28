import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

export interface HookTarget {
  url: string
  /** Name of the environment variable that holds the session's hook secret. */
  secretEnv: string
}

export interface AgentSpec {
  id: string
  name: string
  /** Throws a user-facing message when the agent cannot run on this machine. */
  launch(hooks: HookTarget): { command: string; args: string[] }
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

const CLAUDE_EVENTS = ['UserPromptSubmit', 'PermissionRequest', 'Notification', 'PostToolUse', 'PostToolUseFailure', 'Stop', 'StopFailure', 'Interrupt']

/** Claude Code tells what it is doing through its own hooks. They only observe: the bridge never answers with a decision. */
export function claudeSettings({ url, secretEnv }: HookTarget): string {
  const hook = { type: 'http', url, timeout: 2, headers: { Authorization: `Bearer $${secretEnv}` }, allowedEnvVars: [secretEnv] }
  return JSON.stringify({ hooks: Object.fromEntries(CLAUDE_EVENTS.map((event) => [event, [{ hooks: [hook] }]])) })
}

/** The user's own, unmodified programs. Sign-in and approvals happen in their own screens. */
export const builtinAgents: AgentSpec[] = [
  {
    id: 'claude',
    name: 'Claude Code',
    launch: (hooks) => ({ command: installed('claude', 'Install Claude Code first.'), args: ['--permission-mode', 'default', '--settings', claudeSettings(hooks)] }),
  },
  {
    id: 'agy',
    name: 'Antigravity',
    launch: () => ({ command: installed('agy', 'Install the Antigravity CLI first.'), args: [] }),
  },
]
