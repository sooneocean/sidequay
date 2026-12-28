# Sidequay

English | [繁體中文](README.zh-TW.md)

Your terminal coding agents side by side in one web page, next to the changes they make. The page is static and hosted on Cloudflare; the agents run on your own computer, with your own sign-in.

**[Website and demo](https://sidequay.sooneocean.workers.dev)**

> **0.1.0, beta.** Interfaces will change. Read [Security](#security) before you use it on files you care about.

| Agent | What runs | Tested with |
| --- | --- | --- |
| Claude Code | the `claude` you installed, unmodified | 2.1.358 |
| Antigravity CLI | the `agy` you installed, unmodified | 1.6.1 |

## Use it

You need macOS or Linux, Chrome, Node.js 22.19 or later, and at least one of the CLIs above, installed and signed in. On Linux, npm also compiles a small module, which needs Python and a C++ compiler.

In your project folder:

```sh
npx -y https://github.com/sooneocean/sidequay/releases/download/v0.1.0/sidequay.tgz
```

Open the link that it prints. It contains a one-time token, so treat it like a password. Chrome asks once whether the site may access apps on this device; allow it. Other browsers are not tested.

## How it works

```
page (Cloudflare) ── WebSocket ──> bridge on 127.0.0.1 ── terminal ──> claude, agy
```

- The browser talks to the bridge directly. Cloudflare serves files only and never sees a prompt, a file or the token.
- Each agent runs in a real terminal. You sign in, choose models and approve changes in its own screens. There is no Agent SDK and no API in between.
- Closing or reloading the page does not stop an agent. The bridge keeps its screen and shows it again. **End** stops it, and so does closing the bridge.
- Claude Code reports whether it is working or waiting through its [hooks](https://code.claude.com/docs/en/hooks), added for that session only. Antigravity has no such report, so it only shows that it is running.
- **Changes** is what `git diff` finds since the last commit, whoever made the change.

## Security

The bridge lets a web page type into programs on your computer. It:

- listens on 127.0.0.1 only, and checks a random token, the exact page origin and the host name on every request;
- starts Claude Code in the mode that asks before changes, whatever your settings say.

What it does **not** do:

- **Protect you from the page itself.** Whoever controls the page in `--web` controls your agents while you are connected, and can run commands through them. If you do not want to trust our page, [host your own](#host-your-own-copy).
- **Sandbox the agent.** After you allow a command, it runs with your permissions.
- **Override rules you already have.** Tools allowed in your own settings still run without a question, and you can switch modes in the terminal. Antigravity starts in the mode from its own settings, and does not ask for edits inside the system temp folder.

Report problems as described in [SECURITY.md](SECURITY.md).

## Limits of this version

- Sessions end with the bridge. Use the agent's own `--resume` to continue a conversation.
- One session per agent, and all agents work in the same folder; nothing stops them from editing the same file.
- No Windows support.

## Develop

```sh
npm install
npm run dev:web                                                              # terminal 1: the page
npm start -- --cwd /path/to/project --web http://localhost:5173/app/         # terminal 2: the bridge
```

```sh
npm run typecheck && npm test
npm run build && npm run test:e2e   # the built site in Chrome, with stand-ins for the agents
```

To add another agent, add an entry to `packages/bridge/src/agents.ts`.

### Release and deployment

GitHub Actions does both when something lands on `main`, after the tests have passed:

1. If the version in `packages/bridge/package.json` is new, it is released on GitHub. Change the version in all three `package.json` files and in `version.ts` together.
2. The site is deployed to Cloudflare and compared with the build.

Deployment needs, in the repository's settings under **Secrets and variables → Actions**:

| | |
| --- | --- |
| Variable `CLOUDFLARE_ACCOUNT_ID` | also switches deployment on |
| Secret `CLOUDFLARE_API_TOKEN` | a token that may only edit Workers in that account |
| Variable `SITE_URL` | only for a site at another address |

To go back to the previous version of the site: `npx wrangler rollback` in `apps/web`.

### Host your own copy

```sh
npx wrangler login
npm run deploy -w @sidequay/web
```

Then add `--web https://<your-page>.workers.dev/app/` to the command that starts the bridge.

## License

[MIT](LICENSE). Claude Code and Antigravity have their own terms, which apply when you use them here. This project is not affiliated with Anthropic, Google or Cloudflare.
