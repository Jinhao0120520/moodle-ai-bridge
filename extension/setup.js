const tokenBox = document.getElementById("tokenBox");
const tokenText = document.getElementById("tokenText");
const copyTokenBtn = document.getElementById("copyTokenBtn");
const copyTokenMsg = document.getElementById("copyTokenMsg");
const openGasLink = document.getElementById("openGasLink");
const promptSample = document.getElementById("promptSample");
const copyPromptBtn = document.getElementById("copyPromptBtn");
const copyPromptMsg = document.getElementById("copyPromptMsg");

const SAMPLE_PROMPT =
  "請幫我讀取 Google 雲端硬碟裡的「Moodle最新狀態」文件以及「Moodle課程資料」資料夾裡的簡報，告訴我目前有哪些已過期未繳或即將到期的作業，並幫我整理準備重點。";

promptSample.textContent = `提問範例：「${SAMPLE_PROMPT}」`;

openGasLink.href =
  typeof CONFIG !== "undefined" && CONFIG.GAS_SYNC_URL
    ? CONFIG.GAS_SYNC_URL
    : "https://script.google.com/";

function renderToken(apiToken) {
  if (!apiToken) return;
  tokenBox.style.display = "block";
  tokenText.textContent = apiToken;
}

chrome.storage.local.get(["apiToken"], (res) => {
  renderToken(res.apiToken);
});

chrome.storage.onChanged.addListener((changes) => {
  if (changes.apiToken?.newValue) {
    renderToken(changes.apiToken.newValue);
  }
});

copyTokenBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(tokenText.textContent);
  copyTokenMsg.textContent = "✅ 已複製綁定碼！請點下方 STEP 2 前往 Google 雲端同步網頁。";
});

copyPromptBtn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(SAMPLE_PROMPT);
  copyPromptMsg.textContent = "✅ 已複製提問範例！";
});
