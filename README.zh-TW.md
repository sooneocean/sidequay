# Sidequay

[English](README.md) | 繁體中文

把終端機裡的 coding agent 並排放在同一個網頁，旁邊就是它們改了什麼。網頁是純靜態的，放在 Cloudflare；agent 在你自己的電腦上執行，用你自己的登入。

**[官網與 demo](https://sidequay.sooneocean.workers.dev)**

> **0.1.0 beta。** 介面還會改。用在重要檔案之前，請先看[安全](#安全)。

| Agent | 執行的程式 | 測試版本 |
| --- | --- | --- |
| Claude Code | 你安裝的 `claude`，未經修改 | 2.1.358 |
| Antigravity CLI | 你安裝的 `agy`，未經修改 | 1.6.1 |

## 使用

需要 macOS 或 Linux、Chrome、Node.js 22.19 以上，並至少安裝且登入上面其中一個 CLI。在 Linux 上，npm 還會編譯一個小模組，需要 Python 和 C++ 編譯器。

在你的專案資料夾執行：

```sh
npx -y https://github.com/sooneocean/sidequay/releases/download/v0.1.0/sidequay.tgz
```

打開它印出的連結。連結裡有一次性的 token，請當成密碼保管。Chrome 會問一次是否允許網站存取這台裝置上的應用程式，請按允許。其他瀏覽器還沒測試。

## 運作方式

```
網頁（Cloudflare）── WebSocket ──> 127.0.0.1 上的 bridge ── 終端機 ──> claude、agy
```

- 瀏覽器直接和 bridge 通訊。Cloudflare 只提供檔案，看不到對話、檔案或 token。
- 每個 agent 都在真正的終端機裡執行。登入、選模型、批准變更，都在它自己的畫面上操作，中間沒有 Agent SDK 或 API。
- 關閉或重新整理網頁不會停止 agent，bridge 會保留畫面並重新顯示。按**結束**或關掉 bridge 才會停。
- Claude Code 透過它的 [hooks](https://code.claude.com/docs/en/hooks) 回報正在處理或等你回答，只在這個工作階段加入。Antigravity 沒有這種回報，所以只顯示執行中。
- **變更**是 `git diff` 和上次 commit 比較的結果，不分是誰改的。

## 安全

Bridge 讓網頁能在你電腦的程式裡輸入。它會：

- 只監聽 127.0.0.1，每個請求都檢查隨機 token、網頁來源和主機名稱；
- 不管你自己的設定，一律以「先詢問」模式啟動 Claude Code。

它**不會**：

- **防範網頁本身。** 連線期間，誰控制 `--web` 的網頁，誰就能控制你的 agent，並透過它執行指令。如果不想信任我們的網頁，請[部署你自己的一份](README.md#host-your-own-copy)。
- **把 agent 關進沙箱。** 你允許的指令會用你的權限執行。
- **推翻你已有的規則。** 你在自己設定裡允許過的工具仍然不會詢問，你也可以在終端機裡切換模式。Antigravity 會用它自己設定的模式啟動，在系統暫存資料夾裡改檔也不會詢問。

問題回報方式見 [SECURITY.md](SECURITY.md)。

## 這一版的限制

- Bridge 關掉，工作階段就結束。要接續對話，請用 agent 自己的 `--resume`。
- 每個 agent 只有一個工作階段，而且都在同一個資料夾工作，沒有機制阻止它們改同一個檔案。
- 不支援 Windows。

開發、發佈和部署方式見[英文版](README.md#develop)。

## 授權

[MIT](LICENSE)。Claude Code 和 Antigravity 有各自的條款，在這裡使用時同樣適用。本專案與 Anthropic、Google、Cloudflare 沒有隸屬關係。
