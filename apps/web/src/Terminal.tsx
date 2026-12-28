import { FitAddon } from '@xterm/addon-fit'
import { Terminal as XTerm } from '@xterm/xterm'
import '@xterm/xterm/css/xterm.css'
import { useEffect, useRef } from 'react'
import type { Backend, LinkState, SessionState, Size } from './backend.ts'

interface Props {
  backend: Backend
  sessionId: string
  label: string
  onState: (state: SessionState, exitCode?: number) => void
  onLink: (state: LinkState) => void
}

const FONT_SIZE = 13
const encoder = new TextEncoder()

/** Close to what will fit, so that the agent draws its first screen at about the right size. */
export function guessSize(el: Element | null): Size {
  const { width, height } = el?.getBoundingClientRect() ?? { width: 0, height: 0 }
  return { cols: Math.min(300, Math.max(40, Math.floor((width - 24) / 7.8))), rows: Math.min(120, Math.max(12, Math.floor((height - 16) / 15))) }
}

export function Terminal({ backend, sessionId, label, onState, onLink }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const report = useRef({ onState, onLink })
  report.current = { onState, onLink }

  useEffect(() => {
    const el = host.current!
    const term = new XTerm({
      fontFamily: "ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
      fontSize: FONT_SIZE,
      scrollback: 5000,
      theme: { background: '#13161a', foreground: '#e4e7ec', cursor: '#e8a33d', selectionBackground: '#3d4654' },
    })
    const fit = new FitAddon()
    term.loadAddon(fit)
    term.open(el)
    term.textarea?.setAttribute('aria-label', label)

    // Until the current screen has arrived, the size is the bridge's and not ours to change
    let ready = false
    const refit = () => {
      if (ready && el.clientWidth > 0 && el.clientHeight > 0) fit.fit()
    }
    const link = backend.attach(sessionId, {
      screen: ({ cols, rows }) => {
        ready = false
        term.reset()
        term.resize(cols, rows)
      },
      output: (data) => term.write(data),
      state: (state, exitCode) => {
        report.current.onState(state, exitCode)
        if (!ready)
          term.write('', () => {
            ready = true
            refit()
          })
      },
      link: (state) => report.current.onLink(state),
    })
    // While an old screen is replayed, the terminal must not answer questions that were asked long ago
    term.onData((data) => ready && link.send(encoder.encode(data)))
    term.onBinary((data) => ready && link.send(Uint8Array.from(data, (char) => char.charCodeAt(0))))
    term.onResize((size) => ready && link.resize(size))
    term.attachCustomKeyEventHandler((e) => {
      if (e.key !== 'Enter' || !e.shiftKey || e.isComposing) return true
      // Browsers can tell Shift+Enter from Enter, terminals cannot. Agents read Esc+Enter as a new line.
      if (e.type === 'keydown') {
        e.preventDefault()
        if (ready) link.send(encoder.encode('\x1b\r'))
      }
      return false
    })
    const observer = new ResizeObserver(refit)
    observer.observe(el)
    return () => {
      observer.disconnect()
      link.close()
      term.dispose()
    }
  }, [backend, sessionId, label])

  return <div className="screen" ref={host} />
}
