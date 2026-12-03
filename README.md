# 🎓 Moodle AI Bridge (`Gemini made`)

> **Built with Gemini (Gemini made)**  
> 專為關閉 Moodle App、隱藏行事曆且使用 Google SSO 登入的校園 Moodle 設計，免開電腦即可讓 **ChatGPT** 與 **Gemini** 讀取作業死線、缺交提醒、詳細說明與課程簡報。

---

## 📦 專案結構

- `extension/` — Chrome 擴充功能（一鍵綁定 Moodle `MoodleSession`、即時查詢作業狀態、一鍵開啟同步網頁）
- `extension.zip` — 已打包好的 Chrome 擴充功能壓縮檔（可直接分享給同學在 `chrome://extensions` 載入）
- `worker/` — Cloudflare Worker 後端（支援 `/bind`、`/status?details=1`、`/file` 代理下載、`/mcp` Remote MCP Server，及每 30 分鐘自動續命 Cron）
- `gas/` — Google Apps Script（每 30 分鐘自動將作業狀態寫入 Google 文件 `Moodle最新狀態`，並將課程簡報存進 `Moodle課程資料` 資料夾）
- `GUIDE.md` — 開發者與同學端從頭到尾的完整使用教學
- `openapi.yaml` — ChatGPT Custom GPT Actions 設定檔（備用）

---

## 🚀 快速開始

請直接參閱 [GUIDE.md](./GUIDE.md) 的「第一部分（開發者設定）」與「第二部分（同學端 4 步驟使用教學）」。

---

*Note: Gemini made*
