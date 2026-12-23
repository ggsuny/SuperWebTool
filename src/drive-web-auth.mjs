// The local broker owns the client secret and persistent refresh token.
export const WEB_OAUTH_CLIENT_ID = "383119889197-lon1e378nc7pc6nfi4l7j9kidja3r2av.apps.googleusercontent.com";
export const DRIVE_AUTH_BROKER = "http://127.0.0.1:3219";

export function createWebAuth() {
  let pending;
  async function request(path, body = {}) {
    let response;
    try {
      response = await fetch(`${DRIVE_AUTH_BROKER}${path}`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-PIT-Drive": "1" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(30000),
        credentials: "omit", cache: "no-store"
      });
    } catch {
      throw new Error("无法连接 Google Drive 自动续期服务，请先按 README 安装或启动本机授权服务。");
    }
    const data = await response.json();
    if (!response.ok) {
      const error = new Error(data.message || "Google Drive 自动续期失败，请稍后重试。");
      error.code = data.code;
      throw error;
    }
    return data;
  }
  function validateToken(data) {
    if (typeof data.token !== "string" || !data.token || !Number.isFinite(data.expiresAt) || data.expiresAt <= Date.now()) {
      throw new Error("本机服务未返回有效的 Google Drive 访问令牌。");
    }
    return data.token;
  }
  async function getOrAuthorize(interactive) {
    try { return validateToken(await request("/token")); }
    catch (error) {
      // Transient failures must never trigger new consent.
      if (!interactive || error.code !== "authorization_required") throw error;
    }
    const redirectUri = chrome.identity.getRedirectURL("google-drive");
    const prepared = await request("/prepare", { redirectUri });
    const authUrl = new URL(prepared.url);
    if (authUrl.origin !== "https://accounts.google.com" || authUrl.pathname !== "/o/oauth2/v2/auth"
      || authUrl.searchParams.get("redirect_uri") !== redirectUri
      || authUrl.searchParams.get("response_type") !== "code"
      || authUrl.searchParams.get("state") !== prepared.state || !prepared.state) {
      throw new Error("本机服务返回了无效的 Google 授权地址。");
    }
    let callback;
    try { callback = await chrome.identity.launchWebAuthFlow({ url: prepared.url, interactive: true }); }
    catch { throw new Error("Google 授权未完成，请重试；若显示 400，请检查网页客户端的 HTTPS 回调配置。"); }
    let result;
    try { result = new URL(callback); } catch { throw new Error("Google 授权返回了无效回调地址。"); }
    const expected = new URL(redirectUri);
    if (result.origin !== expected.origin || result.pathname !== expected.pathname || result.hash) {
      throw new Error("Google 授权回调地址不匹配，已拒绝授权结果。");
    }
    const fields = result.searchParams;
    if (fields.getAll("state").length !== 1 || fields.get("state") !== prepared.state) {
      throw new Error("Google 授权 state 不匹配，请重新点击授权。");
    }
    if (fields.has("error")) throw new Error(fields.get("error") === "access_denied" ? "你已取消 Google Drive 授权。" : "Google 授权未完成。");
    if (fields.getAll("code").length !== 1 || !fields.get("code")) throw new Error("Google 未返回授权码。");
    return validateToken(await request("/exchange", { code: fields.get("code"), state: prepared.state }));
  }
  return {
    async getToken(interactive = false) {
      if (pending) return pending;
      pending = getOrAuthorize(interactive);
      try { return await pending; } finally { pending = undefined; }
    },
    async clearToken(token) { await request("/invalidate", { token }); },
    async disconnect() { await request("/disconnect"); }
  };
}
export const webAuth = createWebAuth();
