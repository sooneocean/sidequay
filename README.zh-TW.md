# Sidequay

[English](README.md) | 繁體中文

把本機的 coding agent 並排放在同一個網頁。網頁是純靜態的，可以放在 Cloudflare；agent 在你自己的電腦上執行，用你自己的登入。

> **0.0.1 beta。** 介面還會改。用在重要檔案之前，請先看[安全](#安全)。

| Agent | 連接方式 | 測試版本 |
| --- | --- | --- |
| Claude Code | [claude-agent-acp](https://github.com/agentclientprotocol/claude-agent-acp)，使用你已安裝的 `claude` | 2.1.358 |
| Antigravity CLI | `agy acp` | 1.6.1 |

## 試用

需要 Node.js 22.19 以上、macOS 或 Linux，並至少安裝且登入上面其中一個 CLI。

```sh
npm install
npm run dev:web                      # 終端機 1：網頁
npm start -- --cwd /專案的/絕對路徑    # 終端機 2：bridge
```

打開 bridge 印出的連結。連結裡有一次性的 token，請當成密碼保管。

## 把網頁放到 Cloudflare

```sh
npx wrangler login
npm run deploy -w @sidequay/web
npm start -- --cwd /專案的/絕對路徑 --web https://<你的網頁>.workers.dev
```

請用 Chrome。它會問一次是否允許網站存取這台裝置上的應用程式，請按允許。其他瀏覽器還沒測試。

## 運作方式

```
網頁（Cloudflare 或 localhost）── AG-UI／SSE ──> 127.0.0.1 上的 bridge ── ACP／stdio ──> agent CLI
```

- 瀏覽器直接和 bridge 通訊。Cloudflare 只提供檔案，看不到對話、檔案或 token。
- ACP agent 會停在一輪中間等核准；AG-UI 則是結束這次 run，再用新的 run 帶回答。Bridge 會保住那一輪並把兩邊接起來，所以一輪可能包含多個 run。
- 關閉或重新整理網頁不會停止 agent，bridge 會保存事件並補送。只有按**停止**才會停。

端點說明見[英文版](README.md#use-the-bridge-from-your-own-app)。

## 安全

Bridge 讓網頁能在你的電腦上執行 coding agent。它會：

- 只監聽 127.0.0.1，每個請求都檢查隨機 token、網頁來源和主機名稱；
- 不管你自己的設定，一律用 agent 的「先詢問」模式開始；沒有這種模式的 agent 不會啟動；
- 不轉送 agent 回報的帳號資訊。

它**不會**：

- **把 agent 關進沙箱。** 你允許的指令會用你的權限執行。
- **推翻你已有的規則。** 你在 Claude Code 或 Antigravity 設定裡允許過的工具，仍然不會詢問。Antigravity 在系統暫存資料夾裡改檔也不會詢問。
- **防範網頁本身。** 誰控制 `--web` 的網頁，誰就能控制 agent。請部署你自己的一份。

問題回報方式見 [SECURITY.md](SECURITY.md)。

## 這一版的限制

- 對話只存在 bridge 的記憶體，bridge 關掉就沒了。
- 兩個 agent 在同一個資料夾工作，沒有機制阻止它們改同一個檔案。
- 只支援文字：沒有圖片、模型選單，也不接受網頁提供的工具或 context。
- 不支援 Windows。

## 授權

[MIT](LICENSE)。Claude 轉接器會安裝 Anthropic 的 Claude Agent SDK，它有[自己的條款](https://code.claude.com/docs/en/legal-and-compliance)。本專案與 Anthropic、Google、Cloudflare 沒有隸屬關係。
