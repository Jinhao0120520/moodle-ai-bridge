const bindBtn = document.getElementById("bindBtn");
const queryBtn = document.getElementById("queryBtn");
const openSetupBtn = document.getElementById("openSetupBtn");
const openGasBtn = document.getElementById("openGasBtn");
const resultDiv = document.getElementById("result");

openGasBtn.href =
  typeof CONFIG !== "undefined" && CONFIG.GAS_SYNC_URL
    ? CONFIG.GAS_SYNC_URL
    : "https://script.google.com/";

function showResult(html, type = "success") {
  resultDiv.style.display = "block";
  resultDiv.className = type;
  resultDiv.innerHTML = html;
}

openSetupBtn.addEventListener("click", () => {
  chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
});

async function resolveWorkerUrl() {
  const { workerUrl: storedUrl } = await chrome.storage.local.get(["workerUrl"]);
  if (storedUrl && storedUrl.startsWith("https://")) {
    return storedUrl.replace(/\/+$/, "");
  }
  const configUrl =
    typeof CONFIG !== "undefined" && CONFIG.WORKER_URL
      ? CONFIG.WORKER_URL.replace(/\/+$/, "")
      : "";
  if (configUrl && !configUrl.includes("your-moodle-bridge")) {
    return configUrl;
  }
  return "";
}

function formatDate(iso) {
  if (!iso) return "無期限";
  return new Date(iso).toLocaleString("zh-TW", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function buildChatGptSummary(data) {
  const overdue = data.overdueAssignments || [];
  const events = data.upcomingEvents || [];
  const courses = data.inProgressCourses || [];

  const overdueLines = overdue.length
    ? overdue
        .map(
          (a) =>
            `- [已過期未繳] ${a.name}（課程：${a.course}｜期限：${a.dueText}｜狀態：${a.statusText}）`
        )
        .join("\n")
    : "- 目前沒有已過期未繳的作業";

  const eventLines = events.length
    ? events
        .map(
          (ev) =>
            `- ${ev.overdue ? "[已逾期] " : ""}${ev.name}（課程：${ev.course || "未分類"}｜期限：${formatDate(ev.dueDate)}）`
        )
        .join("\n")
    : "- 目前沒有即將到期的作業或活動";

  const courseLines = courses.length
    ? courses
        .map((c) => `- ${c.fullname}${c.progress != null ? `（進度：${c.progress}%）` : ""}`)
        .join("\n")
    : "- 目前沒有進行中的課程";

  return `以下是我目前的 Moodle 課程與作業狀態（同步時間：${formatDate(data.syncedAt)}），請幫我整理重點與待辦順序：

【⚠️ 已過期未繳作業】
${overdueLines}

【即將到期作業／活動】
${eventLines}

【進行中課程】
${courseLines}`;
}

bindBtn.addEventListener("click", async () => {
  bindBtn.disabled = true;
  bindBtn.textContent = "綁定中...";
  resultDiv.style.display = "none";

  try {
    const workerUrl = await resolveWorkerUrl();
    if (!workerUrl) {
      chrome.tabs.create({ url: chrome.runtime.getURL("setup.html") });
      throw new Error("尚未設定 Cloudflare Worker 網址！");
    }

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.url || !tab.url.startsWith("https://")) {
      throw new Error("請先切換到已登入的 Moodle 網頁（HTTPS）");
    }

    const urlObj = new URL(tab.url);
    const moodleUrl = urlObj.origin;

    const allCookies = await chrome.cookies.getAll({ url: moodleUrl });
    const sessionCookie =
      allCookies.find(
        (c) =>
          c.name.toLowerCase().startsWith("moodlesession") &&
          !c.name.toLowerCase().includes("test")
      ) || allCookies.find((c) => c.name.toLowerCase().includes("session"));

    if (!sessionCookie?.value) {
      throw new Error("找不到 Moodle Session Cookie，請確認你已經登入 Moodle。");
    }

    const [{ result: sesskey }] = await chrome.scripting.executeScript({
      target: { tabId: tab.id },
      world: "MAIN",
      func: () => window.M?.cfg?.sesskey || null,
    });
    if (!sesskey) {
      throw new Error("找不到 sesskey，請先進入 Moodle 首頁或課程頁面再試。");
    }

    const resp = await fetch(`${workerUrl}/bind`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        moodleUrl,
        cookieName: sessionCookie.name,
        cookie: sessionCookie.value,
        sesskey,
      }),
    });

    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || "雲端綁定失敗");
    }

    await chrome.storage.local.set({ apiToken: data.apiToken });

    showResult(
      `綁定成功！複製綁定碼後，點上方「開啟 Google 雲端同步網頁」貼上即可：<br><code>${data.apiToken}</code>
       <button id="copyBtn" class="secondary-btn">📋 複製綁定碼</button>`,
      "success"
    );

    document.getElementById("copyBtn").addEventListener("click", async () => {
      await navigator.clipboard.writeText(data.apiToken);
      document.getElementById("copyBtn").textContent = "✅ 已複製！";
    });
  } catch (err) {
    showResult(err.message, "error");
  } finally {
    bindBtn.disabled = false;
    bindBtn.textContent = "1️⃣ 一鍵綁定目前 Moodle";
  }
});

queryBtn.addEventListener("click", async () => {
  queryBtn.disabled = true;
  queryBtn.textContent = "查詢中...";
  resultDiv.style.display = "none";

  try {
    const workerUrl = await resolveWorkerUrl();
    if (!workerUrl) {
      throw new Error("尚未設定 Worker 網址。");
    }

    const { apiToken } = await chrome.storage.local.get(["apiToken"]);
    if (!apiToken) {
      throw new Error("尚未綁定 Moodle，請先登入 Moodle 後點擊「1️⃣ 一鍵綁定目前 Moodle」。");
    }

    const resp = await fetch(`${workerUrl}/status?token=${encodeURIComponent(apiToken)}&details=1`);
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.message || data.error || "查詢失敗，請重新綁定 Moodle。");
    }

    const overdue = data.overdueAssignments || [];
    const events = data.upcomingEvents || [];
    const courses = data.inProgressCourses || [];

    const overdueHtml = overdue.length
      ? `<div class="section-title" style="color:#dc2626">⚠️ 已過期未繳 (${overdue.length})</div>
         <ul class="status-list">${overdue
           .map(
             (a) =>
               `<li><strong>${a.name}</strong><br><span style="color:#64748b">${a.course}｜${a.dueText} (${a.statusText})</span></li>`
           )
           .join("")}</ul>`
      : "";

    const eventsHtml = events.length
      ? `<ul class="status-list">${events
          .map(
            (ev) =>
              `<li>${ev.overdue ? "⚠️ " : ""}<strong>${ev.name}</strong><br><span style="color:#64748b">${ev.course || ""}｜${formatDate(ev.dueDate)}</span></li>`
          )
          .join("")}</ul>`
      : `<div style="color:#64748b;margin:4px 0 8px 0;">目前沒有即將到期的作業或活動</div>`;

    const coursesHtml = courses.length
      ? `<ul class="status-list">${courses
          .map(
            (c) =>
              `<li>${c.fullname}${c.progress != null ? ` (${c.progress}%)` : ""}</li>`
          )
          .join("")}</ul>`
      : `<div style="color:#64748b;margin:4px 0 8px 0;">目前沒有進行中的課程</div>`;

    showResult(
      `${overdueHtml}
       <div class="section-title">📌 即將到期作業／活動 (${events.length})</div>
       ${eventsHtml}
       <div class="section-title">📚 進行中課程 (${courses.length})</div>
       ${coursesHtml}
       <button id="copySummaryBtn" class="secondary-btn">📋 複製摘要到 ChatGPT / Gemini</button>
       <a class="btn-link secondary-btn" href="https://chatgpt.com/" target="_blank" rel="noopener">🚀 打開 ChatGPT 貼上</a>`,
      "neutral"
    );

    const summaryText = buildChatGptSummary(data);
    document.getElementById("copySummaryBtn").addEventListener("click", async () => {
      await navigator.clipboard.writeText(summaryText);
      document.getElementById("copySummaryBtn").textContent = "✅ 已複製摘要！";
    });
  } catch (err) {
    showResult(err.message, "error");
  } finally {
    queryBtn.disabled = false;
    queryBtn.textContent = "🔍 即時查詢 Moodle 狀態";
  }
});
