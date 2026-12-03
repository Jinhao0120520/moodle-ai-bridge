const WORKER_BASE_URL = "https://moodle-gpt-bridge.tcu-fly.workers.dev";
const WORKER_STATUS_URL = `${WORKER_BASE_URL}/status`;
const DOC_TITLE = "Moodle最新狀態";
const FOLDER_TITLE = "Moodle課程資料";
const PROP_TOKEN_KEY = "MOODLE_API_TOKEN";
const PROP_DOC_ID_KEY = "MOODLE_DOC_ID";
const PROP_FOLDER_ID_KEY = "MOODLE_FOLDER_ID";
const PROP_DOWNLOADED_URLS_KEY = "MOODLE_DOWNLOADED_URLS";

/**
 * 網頁進入點
 */
function doGet() {
  return HtmlService.createHtmlOutputFromFile("Index")
    .setTitle("TCU Moodle ➔ Gemini 雲端同步設定")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

/**
 * 讀取目前使用者的設定狀態（供前端載入時顯示）
 */
function getUserStatus() {
  const props = PropertiesService.getUserProperties();
  const token = props.getProperty(PROP_TOKEN_KEY) || "";
  const docId = props.getProperty(PROP_DOC_ID_KEY) || "";
  const triggers = ScriptApp.getProjectTriggers();
  const hasSchedule = triggers.some(
    (t) => t.getHandlerFunction() === "syncMoodleStatus"
  );

  let docUrl = "";
  if (docId) {
    try {
      const file = DriveApp.getFileById(docId);
      if (!file.isTrashed()) {
        docUrl = DocumentApp.openById(docId).getUrl();
      } else {
        props.deleteProperty(PROP_DOC_ID_KEY);
      }
    } catch (e) {
      props.deleteProperty(PROP_DOC_ID_KEY);
    }
  }

  return {
    hasToken: Boolean(token),
    maskedToken: token ? token.slice(0, 6) + "••••••••" : "",
    hasSchedule: hasSchedule,
    docUrl: docUrl,
  };
}

/**
 * 儲存 Token、立即執行一次同步，並設定 30 分鐘排程
 */
function startSync(apiToken) {
  if (!apiToken || apiToken.trim() === "") {
    throw new Error("請輸入有效的 API Token！");
  }

  const cleanToken = apiToken.trim();
  const props = PropertiesService.getUserProperties();
  props.setProperty(PROP_TOKEN_KEY, cleanToken);

  // 1. 立即執行一次同步，驗證 Token 並建立/更新文件與簡報附件
  const syncResult = syncMoodleStatus();

  // 2. 清除舊的同名稱 Trigger（防重複排程）
  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach((trigger) => {
    if (trigger.getHandlerFunction() === "syncMoodleStatus") {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  // 3. 建立每 30 分鐘自動執行的排程
  ScriptApp.newTrigger("syncMoodleStatus")
    .timeBased()
    .everyMinutes(30)
    .create();

  return {
    message: `同步成功！已設定每 30 分鐘自動更新（本次新存 ${syncResult.newFilesCount} 份簡報/附件）。`,
    docUrl: syncResult.docUrl,
    updatedAt: syncResult.updatedAt,
  };
}

/**
 * 停止自動排程並清除 Token
 */
function stopSync() {
  const props = PropertiesService.getUserProperties();
  props.deleteProperty(PROP_TOKEN_KEY);

  const triggers = ScriptApp.getProjectTriggers();
  triggers.forEach((trigger) => {
    if (trigger.getHandlerFunction() === "syncMoodleStatus") {
      ScriptApp.deleteTrigger(trigger);
    }
  });

  return "已停止自動同步並清除 Token（雲端硬碟中的既有文件與教材已保留）。";
}

/**
 * 核心同步函式（手動觸發與 30 分鐘排程皆呼叫此函式）
 */
function syncMoodleStatus() {
  const props = PropertiesService.getUserProperties();
  const token = props.getProperty(PROP_TOKEN_KEY);

  if (!token) {
    throw new Error("找不到 API Token，請重新輸入並啟動同步。");
  }

  // 1. 呼叫 Cloudflare Worker 取得含作業細節與簡報清單的狀態
  const url = `${WORKER_STATUS_URL}?token=${encodeURIComponent(token)}&details=1`;
  const response = UrlFetchApp.fetch(url, {
    method: "get",
    muteHttpExceptions: true,
  });

  const statusCode = response.getResponseCode();
  const rawText = response.getContentText();

  if (statusCode !== 200) {
    throw new Error(`Worker 回應錯誤 (HTTP ${statusCode})：${rawText}`);
  }

  // 2. 取得或建立固定的 Google 文件（防重複建檔）
  const doc = getOrCreateTargetDoc(props);
  const body = doc.getBody();

  // 3. 格式化內容（含作業詳細說明）
  const nowStr = Utilities.formatDate(new Date(), "Asia/Taipei", "yyyy-MM-dd HH:mm:ss");
  const formattedContent = formatWorkerPayload(rawText);

  body.clear();
  body.appendParagraph(`【${DOC_TITLE}】`).setHeading(DocumentApp.ParagraphHeading.HEADING1);
  body.appendParagraph(`最後同步時間：${nowStr}（每 30 分鐘自動更新）`).setItalic(true);
  body.appendHorizontalRule();
  body.appendParagraph(formattedContent);
  doc.saveAndClose();

  // 4. 下載老師的簡報與作業附件存進「Moodle課程資料」資料夾
  let newFilesCount = 0;
  try {
    const parsed = JSON.parse(rawText);
    newFilesCount = syncAttachmentsToDrive(props, token, parsed);
  } catch (e) {
    // 檔案下載失敗不影響主文件更新
  }

  return {
    docUrl: doc.getUrl(),
    updatedAt: nowStr,
    newFilesCount: newFilesCount,
  };
}

/**
 * 取得既有文件；若不存在或被刪除則新建一份並記住 ID
 */
function getOrCreateTargetDoc(props) {
  const savedDocId = props.getProperty(PROP_DOC_ID_KEY);

  if (savedDocId) {
    try {
      const file = DriveApp.getFileById(savedDocId);
      if (!file.isTrashed()) {
        return DocumentApp.openById(savedDocId);
      }
    } catch (e) {
      // 檔案不存在或無權限，繼續往下建立新檔
    }
  }

  const newDoc = DocumentApp.create(DOC_TITLE);
  props.setProperty(PROP_DOC_ID_KEY, newDoc.getId());
  return newDoc;
}

/**
 * 取得或建立「Moodle課程資料」雲端硬碟資料夾
 */
function getOrCreateTargetFolder(props) {
  const savedFolderId = props.getProperty(PROP_FOLDER_ID_KEY);
  if (savedFolderId) {
    try {
      const folder = DriveApp.getFolderById(savedFolderId);
      if (!folder.isTrashed()) return folder;
    } catch (e) {
      // 資料夾不存在，重新建立
    }
  }

  const folders = DriveApp.getFoldersByName(FOLDER_TITLE);
  if (folders.hasNext()) {
    const existing = folders.next();
    props.setProperty(PROP_FOLDER_ID_KEY, existing.getId());
    return existing;
  }

  const newFolder = DriveApp.createFolder(FOLDER_TITLE);
  props.setProperty(PROP_FOLDER_ID_KEY, newFolder.getId());
  return newFolder;
}

function sanitizeFileName(name) {
  return (name || "").replace(/[\\/:*?"<>|]/g, "_").replace(/\s+/g, " ").trim();
}

function buildCleanDriveFileName(coursePrefix, itemTitle, rawBlobName) {
  // 去掉開頭學期課號（例如 "1151UGNGE1A582007-中文閱讀與書寫" -> "中文閱讀與書寫"）
  const shortCourse = sanitizeFileName(
    (coursePrefix || "Moodle").replace(/^[0-9A-Za-z_]+[-_\s]+/, "")
  ).slice(0, 20);

  const blobName = sanitizeFileName(rawBlobName);
  const extMatch = blobName.match(/(\.[a-zA-Z0-9]{1,6})$/);
  const ext = extMatch ? extMatch[1] : "";
  const isGenericBlobName =
    !blobName || /^(file|download|view)(\.[a-zA-Z0-9]+)?$/i.test(blobName);

  const cleanTitle = sanitizeFileName(itemTitle).replace(/^(檔案|文件|資源)\s*/, "");
  let finalBase = isGenericBlobName ? cleanTitle || "課程附件" : blobName.replace(/(\.[a-zA-Z0-9]{1,6})$/, "");

  // 若實際檔名是英數代號但 Moodle 上有清楚的中文標題，優先保留標題
  if (!isGenericBlobName && cleanTitle && !finalBase.includes(cleanTitle) && cleanTitle.length <= 40) {
    finalBase = `${cleanTitle}`;
  }

  return `[${shortCourse}] ${finalBase}${ext}`;
}

/**
 * 將尚未下載過的簡報/PDF 附件存進 Google 雲端硬碟（每次最多抓 10 份避免超時）
 */
function syncAttachmentsToDrive(props, token, data) {
  const folder = getOrCreateTargetFolder(props);
  let downloaded = [];
  try {
    downloaded = JSON.parse(props.getProperty(PROP_DOWNLOADED_URLS_KEY) || "[]");
  } catch (e) {
    downloaded = [];
  }
  const downloadedSet = new Set(downloaded);

  const candidates = [];
  (data.upcomingEvents || []).forEach((ev) => {
    (ev.attachments || []).forEach((att) => {
      candidates.push({
        prefix: ev.course || ev.name,
        title: att.title,
        url: att.url,
      });
    });
  });
  (data.inProgressCourses || []).forEach((course) => {
    (course.resources || []).forEach((res) => {
      candidates.push({
        prefix: course.fullname,
        title: res.title,
        url: res.url,
      });
    });
  });

  let count = 0;
  for (const item of candidates) {
    if (count >= 10) break;
    if (!item.url || downloadedSet.has(item.url)) continue;

    try {
      const proxyUrl = `${WORKER_BASE_URL}/file?token=${encodeURIComponent(
        token
      )}&url=${encodeURIComponent(item.url)}`;
      const res = UrlFetchApp.fetch(proxyUrl, { muteHttpExceptions: true });
      if (res.getResponseCode() !== 200) continue;

      const blob = res.getBlob();
      const contentType = blob.getContentType() || "";
      // 只存實際檔案，避免存到錯誤 HTML 頁
      if (contentType.includes("text/html")) continue;

      const finalName = buildCleanDriveFileName(item.prefix, item.title, blob.getName());
      blob.setName(finalName);

      folder.createFile(blob);
      downloaded.push(item.url);
      downloadedSet.add(item.url);
      count++;
      Utilities.sleep(400); // 溫和延遲，避免短時間連續請求
    } catch (e) {
      // 單一檔案下載失敗略過
    }
  }

  if (count > 0) {
    props.setProperty(
      PROP_DOWNLOADED_URLS_KEY,
      JSON.stringify(downloaded.slice(-200))
    );
  }
  return count;
}

function formatTaipeiTime(isoString) {
  if (!isoString) return "無期限";
  return Utilities.formatDate(new Date(isoString), "Asia/Taipei", "yyyy-MM-dd HH:mm");
}

/**
 * 將 Worker 回傳資料轉為最適合 Gemini 閱讀的純文字結構
 */
function formatWorkerPayload(rawText) {
  try {
    const data = JSON.parse(rawText);
    if (data.summaryText) {
      return data.summaryText;
    }

    const overdue = data.overdueAssignments || [];
    const submitted = data.submittedAssignments || [];
    const events = data.upcomingEvents || [];
    const courses = data.inProgressCourses || [];

    const overdueLines = overdue.length
      ? overdue
          .map(
            (a) =>
              `• [缺交/逾期] ${a.name}｜課程：${a.course}｜原期限：${a.dueText}｜狀態：${a.statusText}`
          )
          .join("\n") +
        "\n（註：部分分組報告或實體繳交作業若未在個人帳號上傳電子檔，系統亦可能顯示為尚未繳交）"
      : "• 目前沒有已過期未繳的作業";

    const submittedLines = submitted.length
      ? submitted
          .map((a) => {
            const gradePart = a.gradeText && a.gradeText !== "-" ? `｜成績：${a.gradeText}` : "";
            return `• [已繳交] ${a.name}｜課程：${a.course}｜狀態：${a.statusText}${gradePart}`;
          })
          .join("\n")
      : "• 目前沒有已繳交紀錄";

    const eventLines = events.length
      ? events
          .map((ev) => {
            const head = `• ${ev.overdue ? "[已逾期] " : ""}${ev.name}｜課程：${
              ev.course || "未分類"
            }｜期限：${formatTaipeiTime(ev.dueDate)}`;
            const desc = ev.description ? `\n  詳細說明：${ev.description}` : "";
            const atts =
              ev.attachments && ev.attachments.length
                ? `\n  作業附件：${ev.attachments.map((a) => a.title).join("、")}`
                : "";
            return head + desc + atts;
          })
          .join("\n\n")
      : "• 目前沒有即將到期的作業或活動";

    const courseLines = courses.length
      ? courses
          .map((c) => {
            const head = `• ${c.fullname}${
              c.progress != null ? `（進度：${c.progress}%）` : ""
            }`;
            const resList =
              c.resources && c.resources.length
                ? `\n  教材與簡報：${c.resources.map((r) => r.title).join("、")}`
                : "";
            return head + resList;
          })
          .join("\n\n")
      : "• 目前沒有進行中的課程";

    return [
      `【⚠️ 已過期未繳交作業（共 ${overdue.length} 項）】`,
      overdueLines,
      "",
      `【✅ 已完成繳交作業與成績（共 ${submitted.length} 項）】`,
      submittedLines,
      "",
      `【即將到期作業／活動（共 ${events.length} 項）】`,
      eventLines,
      "",
      `【進行中課程與所有簡報清單（共 ${courses.length} 門）】`,
      courseLines,
    ].join("\n");
  } catch (e) {
    return rawText;
  }
}
