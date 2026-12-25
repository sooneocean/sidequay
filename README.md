# Sidequay

English | [繁體中文](README.zh-TW.md)

Put your local coding agents side by side in one web page. The page is static and can be hosted on Cloudflare; the agents run on your own computer, with your own sign-in.

> **0.0.1, beta.** Interfaces will change. Read [Security](#security) before you use it on files you care about.

| Agent | How it connects | Tested with |
| --- | --- | --- |
| Claude Code | [claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp), driving the `claude` you installed | 2.1.358 |
| Antigravity CLI | `agy acp` | 1.6.1 |

## Try it

You need Node.js 22.19 or later, macOS or Linux, and at least one of the CLIs above, installed and signed in.

```sh
npm install
npm run dev:web                               # terminal 1: the page
npm start -- --cwd /absolute/path/to/project  # terminal 2: the bridge
```

Open the link that the bridge prints. It contains a one-time token, so treat it like a password.

## Host the page on Cloudflare

```sh
npx wrangler login
npm run deploy -w @sidequay/web
npm start -- --cwd /absolute/path/to/project --web https://<your-page>.workers.dev
```

Use Chrome. It asks once whether the site may access apps on this device; allow it. Other browsers are not tested.

## How it works

```
page (Cloudflare or localhost) ── AG-UI over SSE ──> bridge on 127.0.0.1 ── ACP over stdio ──> agent CLI
```

- The browser talks to the bridge directly. Cloudflare serves files only and never sees a prompt, a file or the token.
- An ACP agent waits in the middle of a turn for an approval, while AG-UI ends the run and starts a new one with the answer. The bridge holds the turn open and joins the two, so one turn can span several runs.
- Closing or reloading the page does not stop an agent. The bridge keeps the events and replays them. Only **Stop** stops it.

### Use the bridge from your own app

Any AG-UI 1.0 client works. Approvals arrive as interrupts and are answered with `resume` and `{ "optionId": "…" }`.

| Endpoint (`Authorization: Bearer <token>`) | |
| --- | --- |
| `GET /v1/info` | agents and open conversations |
| `POST /v1/agents/:agent/runs` | `RunAgentInput` in, AG-UI events out |
| `GET /v1/threads/:id/events?after=<n>` | replay after event `n`, then follow |
| `POST /v1/threads/:id/cancel` | stop the current turn |
| `DELETE /v1/threads/:id` | end the conversation and its process |

To add another ACP agent, add an entry to `packages/bridge/src/agents.ts`.

## Security

The bridge lets a web page run a coding agent on your computer. It:

- listens on 127.0.0.1 only, and checks a random token, the exact page origin and the host name on every request;
- starts every session in the agent's "ask first" mode, whatever your own settings say, and refuses agents without one;
- does not pass on the account details that agents report.

What it does **not** do:

- **Sandbox the agent.** After you allow a command, it runs with your permissions.
- **Override rules you already have.** Tools allowed in your own Claude Code or Antigravity settings still run without a question. Antigravity also does not ask for edits inside the system temp folder.
- **Protect you from the page itself.** Whoever controls the page in `--web` controls the agent. Host your own copy.

Report problems as described in [SECURITY.md](SECURITY.md).

## Limits of this version

- Conversations live in the bridge's memory and end with it.
- Both agents work in the same folder; nothing stops them from editing the same file.
- Text only: no images, no model picker, no tools or context supplied by the page.
- No Windows support.

## Develop

```sh
npm run typecheck && npm test
npm run build && npm run test:public   # Chrome's permission for local access; needs Chrome
npm run build && npm run test:real     # the real CLIs; needs Chrome and uses a little of your quota
```

## License

[MIT](LICENSE). The Claude adapter installs Anthropic's Claude Agent SDK, which has [its own terms](https://code.claude.com/docs/en/legal-and-compliance). This project is not affiliated with Anthropic, Google or Cloudflare.
