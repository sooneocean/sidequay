import { useMemo } from 'react'
import type { FileDiff } from './chat.ts'
import { diffLines, withContext } from './diff.ts'

export const shortPath = (path: string, cwd: string) => (path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path)

export function Diff({ diff }: { diff: FileDiff }) {
  const lines = useMemo(() => withContext(diffLines(diff.oldText, diff.newText)), [diff.oldText, diff.newText])
  return (
    <pre className="diff" tabIndex={0}>
      {lines.map((line, i) => (
        <span key={i} className={line ? { ' ': 'same', '+': 'add', '-': 'del' }[line.sign] : 'gap'}>
          {line ? `${line.sign} ${line.text}` : '⋯'}
          {'\n'}
        </span>
      ))}
    </pre>
  )
}
