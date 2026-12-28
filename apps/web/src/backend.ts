/** What the workspace needs. The bridge provides it for real; the demo on the front page plays it. */
export interface Backend {
  info(): Promise<BridgeInfo>
  changes(): Promise<Changes>
  /** Starts an agent and returns the id of its session. */
  start(agentId: string, size: Size): Promise<string>
  attach(sessionId: string, events: TerminalEvents): TerminalLink
  end(sessionId: string): Promise<void>
}

export interface Size {
  cols: number
  rows: number
}
/** `open`: running, but this agent does not say whether it is busy. */
export type SessionState = 'open' | 'idle' | 'working' | 'waiting' | 'exited'
/** `elsewhere`: a newer page took over. `gone`: the bridge no longer has the session. */
export type LinkState = 'live' | 'lost' | 'elsewhere' | 'gone' | 'expired'

export interface TerminalEvents {
  /** A connection starts: what is on screen now is stale, and the current screen follows as output. */
  screen(size: Size): void
  output(data: Uint8Array | string): void
  /** The first one after `screen` also means that the current screen is complete. */
  state(state: SessionState, exitCode?: number): void
  link(state: LinkState): void
}
export interface TerminalLink {
  send(data: Uint8Array): void
  resize(size: Size): void
  close(): void
}

export interface AgentInfo {
  id: string
  name: string
  available: boolean
  reason?: string
}
export interface BridgeInfo {
  version: string
  protocol: number
  cwd: string
  agents: AgentInfo[]
  sessions: Array<{ id: string; agentId: string; state: SessionState }>
}
export interface FileChange {
  path: string
  status: 'added' | 'modified' | 'deleted' | 'untracked'
  patch: string | null
}
export interface Changes {
  git: boolean
  files: FileChange[]
  truncated: boolean
}
