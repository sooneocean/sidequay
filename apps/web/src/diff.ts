export interface DiffLine {
  sign: ' ' | '+' | '-'
  text: string
}

const MAX_CELLS = 1_000_000
const lines = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'))

/** Line diff (longest common subsequence). Very large inputs are shown as a full replacement. */
export function diffLines(oldText: string | null, newText: string): DiffLine[] {
  const a = lines(oldText ?? '')
  const b = lines(newText)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const x = a.slice(start, a.length - end)
  const y = b.slice(start, b.length - end)
  const same = (text: string): DiffLine => ({ sign: ' ', text })
  const middle: DiffLine[] = []
  if (x.length * y.length > MAX_CELLS) middle.push(...x.map((text): DiffLine => ({ sign: '-', text })), ...y.map((text): DiffLine => ({ sign: '+', text })))
  else {
    const width = y.length + 1
    const table = new Uint32Array((x.length + 1) * width)
    for (let i = x.length - 1; i >= 0; i--)
      for (let j = y.length - 1; j >= 0; j--) table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1]! + 1 : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!)
    let i = 0
    let j = 0
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) {
        middle.push(same(x[i]!))
        i++
        j++
      } else if (i < x.length && (j >= y.length || table[(i + 1) * width + j]! >= table[i * width + j + 1]!)) middle.push({ sign: '-', text: x[i++]! })
      else middle.push({ sign: '+', text: y[j++]! })
    }
  }
  return [...a.slice(0, start).map(same), ...middle, ...a.slice(a.length - end).map(same)]
}

/** Hides unchanged stretches, keeping a few lines around each change. `null` marks a gap. */
export function withContext(all: DiffLine[], around = 3): Array<DiffLine | null> {
  const keep = new Set<number>()
  all.forEach(({ sign }, i) => {
    if (sign !== ' ') for (let k = i - around; k <= i + around; k++) keep.add(k)
  })
  const out: Array<DiffLine | null> = []
  all.forEach((line, i) => {
    if (keep.has(i)) out.push(line)
    else if (out.at(-1) !== null) out.push(null)
  })
  return out
}
