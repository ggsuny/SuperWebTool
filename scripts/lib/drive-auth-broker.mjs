import { createServer } from "node:http";
import { randomBytes, createHash } from "node:crypto";
import { mkdir, readFile, writeFile, rename, rm } from "node:fs/promises";
import { dirname } from "node:path";

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

export async function privateWrite(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temp = `${path}.${randomBytes(8).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  await rename(temp, path);
}

export function createBroker({ config, tokenPath, port = 3219, fetchImpl = fetch, now = Date.now }) {
  const { clientId, clientSecret, extensionId } = config;
  if (!clientId || !clientSecret || !/^[a-p]{32}$/.test(extensionId)) throw new Error("Invalid broker configuration");
  const origin = `chrome-extension://${extensionId}`;
  const redirectUri = `https://${extensionId}.chromiumapp.org/google-drive`;
  const pending = new Map();
  let cached;
  // Serialize mutations so a late refresh cannot restore disconnected credentials.
  let queue = Promise.resolve();
  function exclusive(action) {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  }
  function failure(message, status = 502, code = "upstream_error") {
    return Object.assign(new Error(message), { status, code });
  }
  function needsAuth() { return failure("请在插件设置中点击「授权 Google Drive」；首次连接或 Google 已撤销授权时需要重新连接。", 401, "authorization_required"); }
  async function readTokens() {
    try {
      const saved = JSON.parse(await readFile(tokenPath, "utf8"));
      return saved.clientId === clientId && saved.extensionId === extensionId ? saved : {};
    } catch (error) { if (error.code === "ENOENT") return {}; throw error; }
  }
  async function googleToken(params) {
    let response;
    try {
      response = await fetchImpl("https://oauth2.googleapis.com/token", {
        method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
        signal: AbortSignal.timeout(20000)
      });
    } catch { throw failure("Google 自动续期暂时无法连接，请检查网络后重试，无需重新授权。"); }
    const data = await response.json();
    if (!response.ok) {
      if (data.error === "invalid_grant") {
        if (params.grant_type === "refresh_token") {
          await rm(tokenPath, { force: true });
          cached = undefined;
        }
        throw needsAuth();
      }
      throw failure("Google 自动续期失败，请检查 OAuth 客户端配置或稍后重试。");
    }
    if (!data.access_token || !/^Bearer$/i.test(data.token_type || "")
      || !Number.isFinite(Number(data.expires_in)) || Number(data.expires_in) <= 60
      || Number(data.expires_in) > 86400
      || (data.scope && !data.scope.split(/\s+/).includes(DRIVE_SCOPE))) {
      throw failure("Google 未返回有效的 Drive 令牌或权限。");
    }
    return data;
  }
  function access(data) { return { token: data.access_token, expiresAt: now() + Number(data.expires_in) * 1000 }; }
  async function token() {
    if (cached?.expiresAt > now() + 60000) return cached;
    const saved = await readTokens();
    if (!saved.refreshToken) throw needsAuth();
    const data = await googleToken({ grant_type: "refresh_token", refresh_token: saved.refreshToken });
    if (data.refresh_token) await privateWrite(tokenPath, { ...saved, refreshToken: data.refresh_token });
    cached = access(data);
    return cached;
  }
  async function route(path, body) {
    if (path === "/token") return token();
    if (path === "/prepare") {
      if (body.redirectUri !== redirectUri) throw failure("插件 ID 与本机服务配置不一致，请重新配置服务。", 400, "configuration_error");
      for (const [key, value] of pending) if (value.expiresAt <= now()) pending.delete(key);
      if (pending.size >= 10) throw failure("授权请求过多，请稍后重试。", 429);
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      pending.set(state, { verifier, expiresAt: now() + 5 * 60000 });
      const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      url.search = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri,
        response_type: "code", scope: DRIVE_SCOPE, access_type: "offline", prompt: "consent",
        state, code_challenge: createHash("sha256").update(verifier).digest("base64url"), code_challenge_method: "S256" }).toString();
      return { url: url.href, state };
    }
    if (path === "/exchange") {
      const request = pending.get(body.state);
      pending.delete(body.state);
      if (!request || request.expiresAt <= now() || typeof body.code !== "string" || !body.code) {
        throw failure("授权请求过期或不匹配，请重新点击授权。", 400, "invalid_state");
      }
      const data = await googleToken({ grant_type: "authorization_code", code: body.code,
        redirect_uri: redirectUri, code_verifier: request.verifier });
      if (!data.scope?.split(/\s+/).includes(DRIVE_SCOPE)) throw failure("未授予 Google Drive 权限，请重新授权。");
      if (!data.refresh_token) throw failure("Google 未返回自动续期凭据，请重新授权并同意离线访问。");
      await privateWrite(tokenPath, { clientId, extensionId, refreshToken: data.refresh_token });
      cached = access(data);
      return cached;
    }
    if (path === "/invalidate") {
      if (body.token === cached?.token) cached = undefined;
      return { ok: true };
    }
    if (path === "/disconnect") {
      const saved = await readTokens();
      if (saved.refreshToken) {
        let response;
        try {
          response = await fetchImpl("https://oauth2.googleapis.com/revoke", { method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({ token: saved.refreshToken }), signal: AbortSignal.timeout(20000) });
        } catch { throw failure("未能撤销 Google 授权，请检查网络后重试。"); }
        if (!response.ok && !(response.status === 400 && (await response.json()).error === "invalid_token")) {
          throw failure("未能撤销 Google 授权，请稍后重试。");
        }
      }
      await rm(tokenPath, { force: true });
      cached = undefined;
      pending.clear();
      return { ok: true };
    }
    throw failure("Unknown endpoint", 404, "not_found");
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    // Host blocks DNS rebinding; Origin + custom header blocks website CSRF.
    if (req.headers.host !== `127.0.0.1:${port || server.address().port}` || req.headers.origin !== origin) {
      res.writeHead(403).end(JSON.stringify({ message: "Forbidden origin" })); return;
    }
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Vary", "Origin");
    if (req.method === "OPTIONS") {
      res.setHeader("Access-Control-Allow-Methods", "POST");
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-PIT-Drive");
      res.writeHead(204).end(); return;
    }
    if (req.method !== "POST" || req.headers["x-pit-drive"] !== "1" || !req.headers["content-type"]?.startsWith("application/json")) {
      res.writeHead(403).end(JSON.stringify({ message: "Forbidden request" })); return;
    }
    try {
      let raw = "";
      for await (const chunk of req) {
        raw += chunk;
        if (raw.length > 16384) throw failure("Request too large", 413);
      }
      let body;
      try { body = JSON.parse(raw); } catch { throw failure("Invalid JSON", 400); }
      if (!body || typeof body !== "object" || Array.isArray(body)) throw failure("Invalid JSON", 400);
      const result = await exclusive(() => route(req.url, body));
      res.writeHead(200).end(JSON.stringify(result));
    } catch (error) {
      res.writeHead(error.status || 500).end(JSON.stringify({ code: error.code || "broker_error",
        message: error.status ? error.message : "本机授权服务发生错误，请检查本机配置和凭据文件权限。" }));
    }
  });
  return server;
}
