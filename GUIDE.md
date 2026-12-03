# 🎓 Moodle ➔ AI 課業小幫手｜完整安裝與使用教學

這套工具讓**即使學校關閉 Moodle App 與行事曆、且採用 Google SSO 登入**的環境，也能免開電腦全自動把作業細節與老師簡報同步到 Google 雲端硬碟，讓 **ChatGPT** 與 **Gemini** 直接讀取。

---

## 第一部分：開發者（只需設定一次）

### 1. 部署 Cloudflare Worker（負責抓取 Moodle 與代理簡報）
1. 確認 Worker 程式碼使用的是最新版 `moodle-gpt-worker/index.js`（支援 `/bind`、`/status?details=1`、`/file` 與 `/mcp`）。
2. 在 Cloudflare Worker 設定中確認：
   * **Bindings（KV Namespace）**：Variable name 填 `MOODLE_KV`，對應到 `moodle-db`。
   * **Triggers（Cron Triggers）**：設定 `*/30 * * * *`（每 30 分鐘自動幫大家的 Session 續命）。
3. 部署後的 Worker 網址：`https://moodle-gpt-bridge.tcu-fly.workers.dev`。

### 2. 部署 Google Apps Script（負責每 30 分鐘寫入同學的雲端硬碟）
1. 前往 [script.google.com](https://script.google.com/) 建立新專案。
2. 貼入 `gas/Code.gs`，並新增 HTML 檔案命名為 `Index`，貼入 `gas/Index.html`。
3. 點右上角 **「部署」➔「新增部署作業」➔「網頁應用程式」**：
   * **執行身分**：選 **「存取網頁應用程式的使用者」**（確保資料存到每位同學自己的雲端硬碟）
   * **誰可以存取**：選 **「任何擁有 Google 帳戶的使用者」**
4. 按 **部署**，記下產生的 `https://script.google.com/macros/s/.../exec` 網址。

### 3. 打包 Chrome 擴充功能給同學
1. 確認 `extension/config.js` 的 `WORKER_URL` 已填入 `https://moodle-gpt-bridge.tcu-fly.workers.dev`。
2. 將 `extension/` 資料夾壓縮成 `.zip` 檔，連同上一步的 GAS 網址一起發給同學。

---

## 第二部分：同學端從頭到尾使用教學（4 步完成）

### 步驟 1：加入 Chrome 擴充功能
1. 下載並解壓縮收到的擴充功能 `.zip` 檔。
2. 打開 Chrome，網址列輸入 `chrome://extensions`。
3. 打開右上角的 **「開發人員模式」**。
4. 點左上角 **「載入未封裝項目」**，選擇解壓縮後的 `extension` 資料夾。

### 步驟 2：一鍵綁定學校 Moodle
1. 開新分頁，用學校帳號登入 **Moodle 首頁**。
2. 點瀏覽器右上角的 **「Moodle GPT 一鍵綁定助手」** 圖示。
3. 按下 **「一鍵綁定目前 Moodle」** ➔ 複製畫面出現的**綁定碼**。

### 步驟 3：連結 Google 雲端硬碟（自動更新作業與簡報）
1. 打開小幫手設定網址（GAS 網頁），建議用**個人 `@gmail.com`** 登入並允許存取 Google 雲端硬碟與文件。
2. 把剛剛複製的**綁定碼**貼進輸入框 ➔ 按 **「開始同步 / 立即更新」**。
3. 完成後你的雲端硬碟會出現：
   * 📄 **`Moodle最新狀態`**（Google 文件，含進行中課程、作業死線與詳細說明）
   * 📁 **`Moodle課程資料`**（資料夾，自動存入老師給的簡報與 PDF 附件）
   *(系統會每 30 分鐘在雲端自動更新一次，電腦關機也會跑！)*

### 步驟 4：連接並向 ChatGPT / Gemini 提問

#### 🟦 在 ChatGPT 詢問
1. 到 ChatGPT 左側 **外掛程式** ➔ 找到 **`Google Drive`** 點右邊的 **`+`** 完成 Google 授權。
2. 回到聊天室直接輸入：
   > `@Google Drive 幫我讀「Moodle最新狀態」和 Moodle課程資料 裡的簡報，整理這週有哪些作業要注意、該怎麼準備？`

*(備選：若有支援自訂 MCP 的工作區，也可在外掛程式新增 `https://moodle-gpt-bridge.tcu-fly.workers.dev/mcp`，選 No authentication 後 `@Moodle 課程助理` 帶入綁定碼直接查詢。)*

#### 🟩 在 Gemini 詢問
1. 確認 Gemini 設定有開啟 **Google Workspace** 擴充功能。
2. 直接在網頁或手機 App 輸入：
   > `@Google 雲端硬碟 幫我讀「Moodle最新狀態」和 Moodle課程資料 裡的簡報，整理這週有哪些作業要注意、該怎麼準備？`

---

## ❓ 常見問題：如果出現「Moodle 登入已過期」怎麼辦？
學校系統久了會自動登出，只要在 Chrome 打開學校 Moodle 重新點一次擴充功能的 **「一鍵綁定目前 Moodle」**，再把新綁定碼貼回步驟 3 的同步網頁按「開始同步 / 立即更新」即可恢復！
