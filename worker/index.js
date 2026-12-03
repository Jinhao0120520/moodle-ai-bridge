import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { env as workerEnv } from "cloudflare:workers";
import { z } from "zod";

const SERVICE_NAME = "moodle-gpt-bridge";
const SERVICE_VERSION = "1.0.1";

/**
 * Cloudflare Worker: Moodle <-> ChatGPT Custom GPT 橋樑
 * 需綁定一個 KV Namespace，名稱設為 MOODLE_KV
 */

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    },
  });
}

async function callMoodleAjax(moodleUrl, cookieName, cookie, sesskey, methodname, args) {
  const endpoint = `${moodleUrl}/lib/ajax/service.php?sesskey=${encodeURIComponent(
    sesskey
  )}&info=${encodeURIComponent(methodname)}`;

  const res = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `${cookieName || "MoodleSession"}=${cookie}`,
    },
    body: JSON.stringify([{ index: 0, methodname, args }]),
  });

  const text = await res.text();
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("SESSION_EXPIRED");
  }

  if (!Array.isArray(parsed) || !parsed[0]) {
    throw new Error("MOODLE_INVALID_RESPONSE");
  }
  if (parsed[0].error) {
    const code = parsed[0].exception?.errorcode || "";
    if (code === "requireloginerror" || code === "invalidsesskey") {
      throw new Error("SESSION_EXPIRED");
    }
    throw new Error(parsed[0].exception?.message || "Moodle API 錯誤");
  }
  return parsed[0].data;
}

async function refreshSesskey(moodleUrl, cookieName, cookie) {
  const res = await fetch(`${moodleUrl}/my/`, {
    headers: { Cookie: `${cookieName || "MoodleSession"}=${cookie}` },
    redirect: "manual",
  });
  if (res.status >= 300 && res.status < 400) {
    throw new Error("SESSION_EXPIRED");
  }
  const html = await res.text();
  const match = html.match(/"sesskey"\s*:\s*"([^"]+)"/);
  if (!match) {
    throw new Error("SESSION_EXPIRED");
  }
  return match[1];
}

class MoodleBridgeError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "MoodleBridgeError";
    this.code = code;
  }
}

function stripHtml(html) {
  return (html || "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n+/g, "\n")
    .trim();
}

function extractAttachmentsFromHtml(html, moodleUrl) {
  const results = [];
  const seen = new Set();
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    let href = match[1].replace(/&amp;/g, "&");
    const label = stripHtml(match[2]);
    if (
      !href.includes("/mod/resource/view.php") &&
      !href.includes("/pluginfile.php/")
    ) {
      continue;
    }
    if (href.startsWith("/")) {
      href = `${moodleUrl}${href}`;
    }
    if (!href.startsWith(moodleUrl) || seen.has(href)) continue;
    seen.add(href);
    results.push({
      title: label || "課程附件",
      url: href,
    });
  }
  return results;
}

function extractFolderLinksFromHtml(html, moodleUrl) {
  const results = [];
  const seen = new Set();
  const linkRegex = /<a[^>]+href=["']([^"']+)["'][^>]*>/gi;
  let match;
  while ((match = linkRegex.exec(html)) !== null) {
    let href = match[1].replace(/&amp;/g, "&");
    if (!href.includes("/mod/folder/view.php")) continue;
    if (href.startsWith("/")) href = `${moodleUrl}${href}`;
    if (!href.startsWith(moodleUrl) || seen.has(href)) continue;
    seen.add(href);
    results.push(href);
  }
  return results;
}

function parseAssignIndexHtml(html, courseName, moodleUrl) {
  const assignments = [];
  const rowRegex = /<tr[^>]*>([\s\S]*?)<\/tr>/gi;
  let rowMatch;
  while ((rowMatch = rowRegex.exec(html)) !== null) {
    const rowHtml = rowMatch[1];
    if (!rowHtml.includes("<td")) continue;

    const cells = [];
    const cellRegex = /<td[^>]*>([\s\S]*?)<\/td>/gi;
    let cellMatch;
    while ((cellMatch = cellRegex.exec(rowHtml)) !== null) {
      cells.push(cellMatch[1]);
    }
    if (cells.length < 4) continue;

    // 找作業連結與名稱
    const linkMatch = rowHtml.match(/<a[^>]+href=["']([^"']*\/mod\/assign\/view\.php[^"']*)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;

    let assignUrl = linkMatch[1].replace(/&amp;/g, "&");
    if (assignUrl.startsWith("/")) assignUrl = `${moodleUrl}${assignUrl}`;
    const name = stripHtml(linkMatch[2]);

    // 常見欄位順序：週次/單元 | 名稱 | 截止日期 | 繳交狀態 | 成績
    const cellTexts = cells.map((c) => stripHtml(c));
    const dueText = cellTexts[2] || "";
    const statusText = cellTexts[3] || "";
    const gradeText = cellTexts[4] || "";

    const isUnsubmitted =
      /未繳|尚未|草稿|no submission|not submitted|draft/i.test(statusText) ||
      statusText === "-" ||
      statusText === "";

    // 嘗試解析日期字串（支援 Moodle 常見中文/英文日期）
    const parsedTime = Date.parse(
      dueText
        .replace(/年|月/g, "/")
        .replace(/日/g, "")
        .replace(/星期[一二三四五六日天]/g, "")
        .trim()
    );
    const isPastDue = !Number.isNaN(parsedTime) && parsedTime < Date.now();

    assignments.push({
      name,
      course: courseName,
      dueText,
      statusText,
      gradeText,
      isUnsubmitted,
      isPastDue,
      url: assignUrl,
    });
  }
  return assignments;
}

async function fetchPageHtml(targetUrl, cookieName, cookie) {
  const res = await fetch(targetUrl, {
    headers: { Cookie: `${cookieName || "MoodleSession"}=${cookie}` },
  });
  if (!res.ok) return "";
  return await res.text();
}

async function getMoodleStatus(env, apiToken, includeDetails = false) {
  const raw = await env.MOODLE_KV.get(`user:${apiToken}`);
  if (!raw) {
    throw new MoodleBridgeError(
      "INVALID_TOKEN",
      "無效或已過期的綁定碼，請透過 Chrome 擴充功能重新綁定。"
    );
  }

  const session = JSON.parse(raw);
  const nowSec = Math.floor(Date.now() / 1000);
  let eventsData;

  try {
    eventsData = await callMoodleAjax(
      session.moodleUrl,
      session.cookieName,
      session.cookie,
      session.sesskey,
      "core_calendar_get_action_events_by_timesort",
      {
        limitnum: 50,
        timesortfrom: nowSec - 86400 * 120,
        limittononsuspendedevents: true,
      }
    );
  } catch (error) {
    if (error.message !== "SESSION_EXPIRED") throw error;
    session.sesskey = await refreshSesskey(
      session.moodleUrl,
      session.cookieName,
      session.cookie
    );
    session.updatedAt = Date.now();
    await env.MOODLE_KV.put(`user:${apiToken}`, JSON.stringify(session), {
      expirationTtl: 60 * 60 * 24 * 30,
    });
    eventsData = await callMoodleAjax(
      session.moodleUrl,
      session.cookieName,
      session.cookie,
      session.sesskey,
      "core_calendar_get_action_events_by_timesort",
      {
        limitnum: 50,
        timesortfrom: nowSec - 86400 * 120,
        limittononsuspendedevents: true,
      }
    );
  }

  const coursesData = await callMoodleAjax(
    session.moodleUrl,
    session.cookieName,
    session.cookie,
    session.sesskey,
    "core_course_get_enrolled_courses_by_timeline_classification",
    { classification: "inprogress", limit: 20, offset: 0 }
  );

  const upcomingEvents = (eventsData.events || []).map((event) => ({
    name: event.name,
    course: event.course?.fullname || "",
    dueDate: event.timesort
      ? new Date(event.timesort * 1000).toISOString()
      : null,
    overdue: Boolean(event.overdue),
    url: event.url,
    description: stripHtml(event.description || ""),
    attachments: [],
  }));

  const inProgressCourses = (coursesData.courses || []).map((course) => ({
    id: course.id,
    fullname: course.fullname,
    progress: course.progress,
    viewurl: course.viewurl,
    resources: [],
  }));

  let overdueAssignments = [];
  let submittedAssignments = [];

  if (includeDetails) {
    // 抓取前 8 項作業/活動頁面的詳細說明與附件
    await Promise.all(
      upcomingEvents.slice(0, 8).map(async (ev) => {
        if (!ev.url || !ev.url.startsWith(session.moodleUrl)) return;
        try {
          const html = await fetchPageHtml(ev.url, session.cookieName, session.cookie);
          if (!ev.description) {
            const introMatch = html.match(/id="intro"[^>]*>([\s\S]*?)<\/div>/i);
            if (introMatch) ev.description = stripHtml(introMatch[1]);
          }
          ev.attachments = extractAttachmentsFromHtml(html, session.moodleUrl)
            .filter((a) => a.url.includes("/pluginfile.php/"))
            .slice(0, 5);
        } catch {
          // 忽略單一頁面抓取失敗
        }
      })
    );

    // 抓取前 8 門進行中課程的簡報（含資料夾）與已過期未繳作業
    await Promise.all(
      inProgressCourses.slice(0, 8).map(async (course) => {
        const courseUrl = course.viewurl || `${session.moodleUrl}/course/view.php?id=${course.id}`;
        try {
          const [courseHtml, assignHtml] = await Promise.all([
            fetchPageHtml(courseUrl, session.cookieName, session.cookie),
            fetchPageHtml(
              `${session.moodleUrl}/mod/assign/index.php?id=${course.id}`,
              session.cookieName,
              session.cookie
            ),
          ]);

          const directResources = extractAttachmentsFromHtml(courseHtml, session.moodleUrl);
          const folderLinks = extractFolderLinksFromHtml(courseHtml, session.moodleUrl).slice(0, 3);
          const folderResources = [];
          for (const folderUrl of folderLinks) {
            try {
              const folderHtml = await fetchPageHtml(folderUrl, session.cookieName, session.cookie);
              folderResources.push(
                ...extractAttachmentsFromHtml(folderHtml, session.moodleUrl).filter((a) =>
                  a.url.includes("/pluginfile.php/")
                )
              );
            } catch {
              // 忽略單一資料夾失敗
            }
          }

          // 合併並去重所有簡報資源
          const seenUrls = new Set();
          course.resources = [...directResources, ...folderResources].filter((r) => {
            if (seenUrls.has(r.url)) return false;
            seenUrls.add(r.url);
            return true;
          });

          // 解析該門課的所有作業，分別歸類為已過期未繳與已完成繳交
          const courseAssigns = parseAssignIndexHtml(assignHtml, course.fullname, session.moodleUrl);
          for (const a of courseAssigns) {
            if (a.isUnsubmitted && a.isPastDue) {
              overdueAssignments.push(a);
            } else if (!a.isUnsubmitted) {
              submittedAssignments.push(a);
            }
          }
        } catch {
          // 忽略單一課程抓取失敗
        }
      })
    );
  }

  return {
    syncedAt: new Date().toISOString(),
    overdueAssignments,
    submittedAssignments,
    upcomingEvents,
    inProgressCourses,
  };
}

function createMoodleMcpServer() {
  const server = new McpServer({
    name: SERVICE_NAME,
    version: SERVICE_VERSION,
  });

  server.registerTool(
    "get_moodle_status",
    {
      title: "查詢 Moodle 課程與待辦",
      description:
        "使用 Chrome 擴充功能產生的綁定碼，查詢該使用者目前進行中的 Moodle 課程、近期活動與作業期限。若回傳登入過期，請使用者回 Moodle 重新綁定。",
      inputSchema: {
        token: z
          .string()
          .uuid()
          .describe("Chrome 擴充功能產生的 Moodle 綁定碼"),
      },
      outputSchema: {
        syncedAt: z.string(),
        upcomingEvents: z.array(
          z.object({
            name: z.string(),
            course: z.string(),
            dueDate: z.string().nullable(),
            overdue: z.boolean(),
            url: z.string().optional(),
          })
        ),
        inProgressCourses: z.array(
          z.object({
            id: z.number(),
            fullname: z.string(),
            progress: z.number().nullable().optional(),
            viewurl: z.string().optional(),
          })
        ),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
      _meta: {
        securitySchemes: [{ type: "noauth" }],
      },
    },
    async ({ token }) => {
      try {
        const result = await getMoodleStatus(workerEnv, token.trim());
        return {
          structuredContent: result,
          content: [{ type: "text", text: JSON.stringify(result) }],
        };
      } catch (error) {
        const code =
          error instanceof MoodleBridgeError ? error.code : error.message;
        const message =
          code === "SESSION_EXPIRED"
            ? "Moodle 登入已過期，請在瀏覽器開啟 Moodle，並用 Chrome 擴充功能重新綁定。"
            : error.message || "查詢 Moodle 時發生未知錯誤。";

        return {
          isError: true,
          content: [
            {
              type: "text",
              text: JSON.stringify({ error: code, message }),
            },
          ],
        };
      }
    }
  );

  return server;
}

const mcpHandler = createMcpHandler(createMoodleMcpServer, {
  route: "/mcp",
  onerror(error) {
    console.error(
      JSON.stringify({ message: "MCP request failed", error: error.message })
    );
  },
});

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (
      request.method === "GET" &&
      (url.pathname === "/" || url.pathname === "/health")
    ) {
      return jsonResponse({
        status: "ok",
        service: SERVICE_NAME,
        version: SERVICE_VERSION,
        kvBound: Boolean(env.MOODLE_KV),
        endpoints: {
          bind: "POST /bind",
          status: "GET /status?token=...&details=1",
          file: "GET /file?token=...&url=...",
          mcp: "POST /mcp",
        },
      });
    }

    if (url.pathname === "/mcp") {
      return mcpHandler(request, env, ctx);
    }

    if (request.method === "OPTIONS") {
      return jsonResponse({}, 204);
    }

    // 1. Chrome 擴充功能一鍵綁定端點
    if (url.pathname === "/bind" && request.method === "POST") {
      const body = await request.json();
      const { moodleUrl, cookieName, cookie, sesskey } = body || {};
      if (!moodleUrl || !cookie || !sesskey) {
        return jsonResponse({ error: "缺少必要參數" }, 400);
      }

      const apiToken = crypto.randomUUID();
      await env.MOODLE_KV.put(
        `user:${apiToken}`,
        JSON.stringify({
          moodleUrl,
          cookieName: cookieName || "MoodleSession",
          cookie,
          sesskey,
          updatedAt: Date.now(),
        }),
        { expirationTtl: 60 * 60 * 24 * 30 } // 最多保留 30 天
      );

      // 記錄 token 清單供定時續命使用（簡化範例）
      return jsonResponse({ apiToken });
    }

    // 2. 給 ChatGPT Custom GPT / GAS 讀取 Moodle 狀態（支援 ?token=xxx 或 Bearer Header，加上 ?details=1 可含作業細節與簡報連結）
    if (url.pathname === "/status" && request.method === "GET") {
      const auth = request.headers.get("Authorization") || "";
      const headerToken = auth.replace(/^Bearer\s+/i, "").trim();
      const queryToken = (url.searchParams.get("token") || "").trim();
      const apiToken = queryToken || headerToken;
      if (!apiToken) {
        return jsonResponse({ error: "缺少綁定碼 token，請先請使用者提供綁定碼" }, 401);
      }

      const includeDetails = url.searchParams.get("details") === "1";

      try {
        const result = await getMoodleStatus(env, apiToken, includeDetails);
        return jsonResponse(result);
      } catch (err) {
        const code = err instanceof MoodleBridgeError ? err.code : err.message;
        if (code === "INVALID_TOKEN" || code === "SESSION_EXPIRED") {
          return jsonResponse(
            {
              error: code,
              message: "Moodle 登入已過期或綁定碼無效，請在瀏覽器打開 Moodle 後點一下擴充功能重新綁定。",
            },
            401
          );
        }
        return jsonResponse({ error: err.message }, 500);
      }
    }

    // 2.5 代理下載 Moodle 課程簡報與作業附件（供 GAS 存進 Google 雲端硬碟）
    if (url.pathname === "/file" && request.method === "GET") {
      const apiToken = (url.searchParams.get("token") || "").trim();
      const targetUrl = (url.searchParams.get("url") || "").trim();
      if (!apiToken || !targetUrl) {
        return jsonResponse({ error: "缺少 token 或 url 參數" }, 400);
      }

      const raw = await env.MOODLE_KV.get(`user:${apiToken}`);
      if (!raw) {
        return jsonResponse({ error: "無效或已過期的綁定碼" }, 401);
      }

      const session = JSON.parse(raw);
      if (!targetUrl.startsWith(`${session.moodleUrl}/`)) {
        return jsonResponse({ error: "不允許存取非該校 Moodle 的網址" }, 403);
      }

      const cookieHeader = `${session.cookieName || "MoodleSession"}=${session.cookie}`;
      let fileRes = await fetch(targetUrl, {
        headers: { Cookie: cookieHeader },
        redirect: "follow",
      });

      // 若是 mod/resource/view.php 回傳嵌入頁而非直接檔案，嘗試抓取其中的 pluginfile.php 連結
      const contentType = fileRes.headers.get("content-type") || "";
      if (contentType.includes("text/html")) {
        const html = await fileRes.text();
        const links = extractAttachmentsFromHtml(html, session.moodleUrl).filter((a) =>
          a.url.includes("/pluginfile.php/")
        );
        if (!links.length) {
          return jsonResponse({ error: "找不到可下載的附件檔案（可能需先登入）" }, 404);
        }
        fileRes = await fetch(links[0].url, {
          headers: { Cookie: cookieHeader },
          redirect: "follow",
        });
      }

      const headers = new Headers();
      headers.set("Content-Type", fileRes.headers.get("content-type") || "application/octet-stream");
      const disposition = fileRes.headers.get("content-disposition");
      if (disposition) headers.set("Content-Disposition", disposition);
      headers.set("Access-Control-Allow-Origin", "*");

      return new Response(fileRes.body, { status: fileRes.status, headers });
    }

    return jsonResponse({ error: "Not Found" }, 404);
  },

  // 3. 定時 Cron 續命（可選）：定期輕敲所有活躍使用者的 Moodle 首頁以延長 Session
  async scheduled(event, env) {
    const list = await env.MOODLE_KV.list({ prefix: "user:" });
    for (const key of list.keys) {
      const raw = await env.MOODLE_KV.get(key.name);
      if (!raw) continue;
      const session = JSON.parse(raw);
      try {
        const newSesskey = await refreshSesskey(
          session.moodleUrl,
          session.cookieName,
          session.cookie
        );
        session.sesskey = newSesskey;
        session.updatedAt = Date.now();
        await env.MOODLE_KV.put(key.name, JSON.stringify(session));
      } catch {
        // 已過期則等使用者下次重新綁定
      }
    }
  },
};
