import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'

export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'untracked'
  /** Unified diff, or null when the file is binary or too large to show. */
  patch: string | null
}
export interface Changes {
  /** False when the folder is not in a Git repository. */
  git: boolean
  files: FileChange[]
  /** True when there is more than is listed. */
  truncated: boolean
}

const MAX_FILES = 100
const MAX_PATCH = 200_000
const MAX_OUTPUT = 20_000_000
/** Git's name for "no files", used before the first commit. */
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
const run = promisify(execFile)

async function git(cwd: string, ...args: string[]): Promise<string> {
  // Looking must not start programs named in the repository's settings, or lock out the agents' own Git commands
  const { stdout } = await run('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotepath=off', ...args], {
    cwd,
    maxBuffer: MAX_OUTPUT,
    timeout: 15_000,
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C' },
  })
  return stdout
}

async function newFilePatch(file: string): Promise<string | null> {
  // O_NOFOLLOW: a link could point at a file outside the folder. O_NONBLOCK: a pipe would wait forever.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => null)
  if (!handle) return null
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > MAX_PATCH) return null
    const text = await handle.readFile('utf8')
    if (text.includes('\0')) return null
    const lines = text === '' ? [] : text.replace(/\n$/, '').split('\n')
    return lines.length ? [`@@ -0,0 +1,${lines.length} @@`, ...lines.map((line) => `+${line}`)].join('\n') : ''
  } finally {
    await handle.close()
  }
}

/** Everything in the folder that differs from the last commit, whoever changed it. */
export async function readChanges(cwd: string): Promise<Changes> {
  const inside = await git(cwd, 'rev-parse', '--is-inside-work-tree').catch(() => '')
  if (inside.trim() !== 'true') return { git: false, files: [], truncated: false }
  const head = await git(cwd, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(() => EMPTY_TREE)
  const base = head.trim()
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--relative']
  const [names, untracked] = await Promise.all([git(cwd, ...flags, '--name-status', '-z', base), git(cwd, 'ls-files', '--others', '--exclude-standard', '-z')])

  const fields = names.split('\0')
  const tracked: Array<{ path: string; status: FileChange['status'] }> = []
  for (let i = 0; i + 1 < fields.length; i += 2) tracked.push({ path: fields[i + 1]!, status: fields[i] === 'A' ? 'added' : fields[i] === 'D' ? 'deleted' : 'modified' })
  const fresh = untracked.split('\0').filter(Boolean)

  const files: FileChange[] = []
  for (const { path, status } of tracked.slice(0, MAX_FILES)) {
    const out = await git(cwd, ...flags, base, '--', `:(literal)${path}`).catch(() => null)
    const start = out?.indexOf('\n@@ ') ?? -1
    let patch: string | null = ''
    if (out === null || (start < 0 && out.includes('\nBinary files '))) patch = null
    else if (start >= 0) patch = out.slice(start + 1).replace(/\n$/, '')
    files.push({ path, status, patch: patch !== null && patch.length > MAX_PATCH ? null : patch })
  }
  for (const path of fresh.slice(0, MAX_FILES - files.length)) files.push({ path, status: 'untracked', patch: await newFilePatch(join(cwd, path)) })
  return { git: true, files, truncated: tracked.length + fresh.length > files.length }
}
