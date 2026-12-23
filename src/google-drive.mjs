import { webAuth, WEB_OAUTH_CLIENT_ID } from "./drive-web-auth.mjs";

export const NOTES_FOLDER_ID = "11aUi4i0rCYJjFp5VhbJiTd84RSXJYM_j";
export const NOTES_FOLDER_URL = `https://drive.google.com/drive/folders/${NOTES_FOLDER_ID}`;
const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
let saveQueue = Promise.resolve();

function checkConfiguration() {
  const oauth = chrome.runtime.getManifest().oauth2;
  if (!oauth?.client_id || oauth.client_id.startsWith("YOUR_")) {
    throw new Error("请先配置 Google OAuth Client ID，详见 README 的 Google Drive 授权设置。插件 ID：" + chrome.runtime.id);
  }
}

async function getToken(interactive = false) {
  checkConfiguration();
  if (usesWebAuth()) return webAuth.getToken(interactive);
  try {
    const result = await chrome.identity.getAuthToken({ interactive, scopes: [DRIVE_SCOPE] });
    const token = typeof result === "string" ? result : result?.token;
    if (!token) throw new Error("未取得授权");
    if (result?.grantedScopes && !result.grantedScopes.includes(DRIVE_SCOPE)) {
      throw new Error("未授予 Google Drive 权限");
    }
    return token;
  } catch {
    throw new Error(interactive
      ? "Google 授权未完成。请重试，并确认 OAuth 配置和测试用户设置。"
      : "请先在插件设置中点击「授权 Google Drive」，授权过期时也可在这里重新连接。");
  }
}

function usesWebAuth() {
  return chrome.runtime.getManifest().oauth2?.client_id === WEB_OAUTH_CLIENT_ID;
}

async function clearToken(token) {
  if (usesWebAuth()) return webAuth.clearToken(token);
  return chrome.identity.removeCachedAuthToken({ token });
}

async function driveRequest(path, init = {}) {
  let token = await getToken();
  for (let attempt = 0; attempt < 2; attempt++) {
    let response;
    try {
      response = await fetch(`https://www.googleapis.com/${path}`, {
        ...init,
        headers: { ...init.headers, Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(20000)
      });
    } catch {
      // An upload might have reached Drive; never blindly retry POST requests.
      throw new Error("无法确认 Google Drive 请求结果，请检查网络及 Notes 文件夹后再重试。笔记草稿已保留。");
    }
    if (response.status === 401 && attempt === 0) {
      await clearToken(token);
      token = await getToken();
      continue;
    }
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      if (response.status === 403 || response.status === 404) {
        throw new Error("无法访问指定 Notes 文件夹。请确认授权账号有写入权限、Google Drive API 已启用，并检查 Google Cloud 的授权配置。");
      }
      throw new Error(`Google Drive 请求失败（${response.status}）：${data.error?.message || "请稍后重试"}`);
    }
    return data;
  }
}

async function getFolder() {
  const folder = await driveRequest(`drive/v3/files/${NOTES_FOLDER_ID}?supportsAllDrives=true&fields=id,name,mimeType,trashed,capabilities(canAddChildren)`);
  if (folder.id !== NOTES_FOLDER_ID || folder.trashed
    || folder.mimeType !== "application/vnd.google-apps.folder" || !folder.capabilities?.canAddChildren) {
    throw new Error("指定 Notes 文件夹不可写，请检查授权账号和文件夹权限。");
  }
  return folder;
}

export async function connectDrive() {
  await getToken(true);
  await getFolder();
  return { connected: true, folderUrl: NOTES_FOLDER_URL };
}

export async function driveStatus() {
  checkConfiguration();
  try {
    await getFolder();
    return { connected: true, folderUrl: NOTES_FOLDER_URL };
  } catch (error) {
    return { connected: false, message: error.message, folderUrl: NOTES_FOLDER_URL };
  }
}

export async function disconnectDrive() {
  if (usesWebAuth()) {
    await webAuth.disconnect();
    return { connected: false };
  }
  const token = await getToken();
  let response;
  try {
    response = await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error();
  } catch {
    throw new Error("未能撤销 Google 授权，请检查网络后重试。");
  }
  await clearToken(token);
  return { connected: false };
}

export function uploadMarkdown(filename, markdown) {
  const task = saveQueue.then(() => uploadOne(filename, markdown));
  saveQueue = task.catch(() => {});
  return task;
}

async function uploadOne(filename, markdown) {
  if (!filename?.endsWith(".md") || /[\\/\x00-\x1f]/.test(filename) || typeof markdown !== "string") {
    throw new Error("无效的 Markdown 文件。");
  }
  await getFolder();
  const names = new Set();
  let pageToken;
  do {
    const params = new URLSearchParams({
      q: `'${NOTES_FOLDER_ID}' in parents and trashed = false`,
      fields: "nextPageToken,incompleteSearch,files(name)", pageSize: "1000",
      supportsAllDrives: "true", includeItemsFromAllDrives: "true"
    });
    if (pageToken) params.set("pageToken", pageToken);
    const page = await driveRequest(`drive/v3/files?${params}`);
    if (page.incompleteSearch) throw new Error("Drive 文件列表不完整，请稍后重试。");
    for (const file of page.files || []) names.add(file.name);
    pageToken = page.nextPageToken;
  } while (pageToken);
  let name = filename;
  for (let suffix = 1; names.has(name); suffix++) name = `${filename.slice(0, -3)} (${suffix}).md`;
  const boundary = `pit_${crypto.randomUUID()}`;
  const metadata = { name, mimeType: "text/markdown", parents: [NOTES_FOLDER_ID] };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n`,
    JSON.stringify(metadata),
    `\r\n--${boundary}\r\nContent-Type: text/markdown; charset=UTF-8\r\n\r\n`,
    markdown, `\r\n--${boundary}--\r\n`
  ], { type: `multipart/related; boundary=${boundary}` });
  const result = await driveRequest("upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,name,parents,webViewLink", {
    method: "POST", headers: { "Content-Type": body.type }, body
  });
  if (!result.id || !result.parents?.includes(NOTES_FOLDER_ID)) {
    throw new Error("无法确认文件已保存到 Notes，请检查网盘后再重试。");
  }
  return { filename: result.name || name, fileId: result.id, url: result.webViewLink, folderUrl: NOTES_FOLDER_URL };
}
