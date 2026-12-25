import { spawn, type ChildProcess } from 'node:child_process'
import { Readable, Writable } from 'node:stream'
import { client, methods, ndJsonStream, PROTOCOL_VERSION, type ClientContext, type RequestPermissionRequest, type RequestPermissionResponse, type SessionUpdate, type StopReason } from '@agentclientprotocol/sdk'
import type { AgentSpec } from './agents.ts'
import { VERSION } from './version.ts'

export interface AcpHandlers {
  update(update: SessionUpdate): void
  permission(request: RequestPermissionRequest): Promise<RequestPermissionResponse>
  /** The process ended without close() being called. */
  exit(reason: string): void
}

export interface AgentSession {
  prompt(text: string): Promise<StopReason>
  cancel(): Promise<void>
  close(): void
}

export type OpenSession = (spec: AgentSpec, cwd: string, handlers: AcpHandlers) => Promise<AgentSession>

const CLOSE_GRACE_MS = 1000
const START_TIMEOUT_MS = 45_000
const AUTH_REQUIRED = -32000

function killTree(child: ChildProcess): void {
  const signal = (name: NodeJS.Signals) => {
    try {
      // The agent leads its own process group, so the tools it started stop with it
      process.kill(-child.pid!, name)
    } catch {
      child.kill(name)
    }
  }
  if (!child.pid || child.exitCode !== null) return
  signal('SIGTERM')
  const timer = setTimeout(() => child.exitCode === null && signal('SIGKILL'), 3000)
  child.once('exit', () => clearTimeout(timer))
}

/** Starts one agent process and one ACP session in it, forced into the mode that asks before changes. */
export const openAcpSession: OpenSession = async (spec, cwd, handlers) => {
  const { command, args, env } = spec.launch()
  const child = spawn(command, args, { cwd, env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'], detached: true })
  let closing = false
  let stderr = ''
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-4000)))
  child.stdin.on('error', () => {}) // reported through exit
  const died = new Promise<never>((_, reject) => {
    const fail = (why: string) => {
      const reason = `${spec.name} stopped unexpectedly (${why}).`
      if (!closing) {
        // stderr stays in the terminal: it may hold account details
        if (stderr.trim()) console.error(`[${spec.id}] ${stderr.trim()}`)
        handlers.exit(reason)
      }
      reject(new Error(reason))
    }
    child.once('error', (err) => fail(err.message))
    child.once('exit', (code, signal) => fail(signal ? `signal ${signal}` : `exit code ${code}`))
  })
  died.catch(() => {})
  // A dying agent's output can close before its exit is known. The exit says why, so wait for it.
  child.stdout.once('close', () => {
    const timer = setTimeout(() => killTree(child), CLOSE_GRACE_MS)
    child.once('exit', () => clearTimeout(timer))
  })
  const explain = async (err: unknown): Promise<never> => {
    if (child.stdout.readableEnded || child.stdout.destroyed) await died
    throw err
  }
  const close = () => {
    closing = true
    killTree(child)
  }

  const app = client({ name: 'sidequay' })
    .onNotification(methods.client.session.update, ({ params }) => handlers.update(params.update))
    .onRequest(methods.client.session.requestPermission, ({ params }) => handlers.permission(params))
    // Vendor notifications carry account e-mail and quota details; nothing here needs them
    .onNotification('*', () => {})
  const agent: ClientContext = app.connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>)).agent

  const start = async () => {
    await agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: 'sidequay', version: VERSION } })
    const { sessionId, modes } = await agent.request(methods.agent.session.new, { cwd, mcpServers: [] }).catch((err: { code?: number }) => {
      throw err?.code === AUTH_REQUIRED ? new Error(`${spec.name} is not signed in. ${spec.loginHint}`) : err
    })
    // User settings may start the agent in a mode that approves its own work. Fail closed.
    if (!modes?.availableModes.some((mode) => mode.id === spec.askMode)) throw new Error(`${spec.name} offers no mode that asks before changes, so it was not started.`)
    await agent.request(methods.agent.session.setMode, { sessionId, modeId: spec.askMode })
    return sessionId
  }

  let timer: NodeJS.Timeout | undefined
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${spec.name} did not start within ${START_TIMEOUT_MS / 1000} seconds.`)), START_TIMEOUT_MS)
    })
    const sessionId = await Promise.race([start().catch(explain), died, timeout])
    return {
      prompt: async (text) => (await Promise.race([agent.request(methods.agent.session.prompt, { sessionId, prompt: [{ type: 'text', text }] }).catch(explain), died])).stopReason,
      cancel: () => agent.notify(methods.agent.session.cancel, { sessionId }),
      close,
    }
  } catch (err) {
    close()
    throw err
  } finally {
    clearTimeout(timer)
  }
}
