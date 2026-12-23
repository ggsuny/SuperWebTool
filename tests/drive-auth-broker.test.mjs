import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { request as httpRequest } from "node:http";
import { createBroker, DRIVE_SCOPE } from "../scripts/lib/drive-auth-broker.mjs";

const extensionId = "pdpajfjncbaecedaejcaihjgimdjakpl";
const origin = `chrome-extension://${extensionId}`;
const redirectUri = `https://${extensionId}.chromiumapp.org/google-drive`;
const config = { clientId: "test-client", clientSecret: "test-secret", extensionId };
async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), "pit-drive-test-"));
  const tokenPath = join(directory, "private", "tokens.json");
  let clock = Date.now(), behavior;
  const upstream = [];
  const fetchImpl = async (url, init) => {
    const body = Object.fromEntries(init.body);
    upstream.push({ url, body });
    if (behavior) return behavior(url, body);
    return Response.json(url.endsWith("/revoke") ? {} : { access_token: `token-${upstream.length}`,
      token_type: "Bearer", expires_in: 3600, scope: DRIVE_SCOPE,
      ...(body.grant_type === "authorization_code" ? { refresh_token: "persistent-refresh" } : {}) });
  };
  let server, base;
  async function start() {
    server = createBroker({ config, tokenPath, port: 0, fetchImpl, now: () => clock });
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  async function stop() {
    const current = server;
    current.closeIdleConnections();
    await new Promise(resolve => current.close(resolve));
  }
  await start();
  t.after(async () => { await stop(); await rm(directory, { recursive: true, force: true }); });
  async function request(path, body = {}, headers = {}) {
    if (headers.Host) return new Promise((resolve, reject) => {
      const req = httpRequest(`${base}${path}`, { method: "POST", headers: { Origin: origin, ...headers } }, res => {
        res.resume(); resolve({ status: res.statusCode });
      });
      req.on("error", reject); req.end();
    });
    return fetch(`${base}${path}`, { method: "POST", headers: { Origin: origin,
      "Content-Type": "application/json", "X-PIT-Drive": "1", ...headers }, body: JSON.stringify(body) });
  }
  async function authorize() {
    const prepared = await (await request("/prepare", { redirectUri })).json();
    const response = await request("/exchange", { state: prepared.state, code: "google-code" });
    assert.equal(response.status, 200);
    return { prepared, data: await response.json() };
  }
  return { request, authorize, upstream, tokenPath,
    advance: ms => { clock += ms; }, behavior: value => { behavior = value; },
    restart: async () => { await stop(); await start(); } };
}

test("offline consent uses PKCE; refresh credentials stay private and survive service restart", async t => {
  const state = await setup(t);
  assert.equal((await state.request("/token")).status, 401);
  const { prepared, data } = await state.authorize();
  const auth = new URL(prepared.url);
  assert.equal(auth.searchParams.get("access_type"), "offline");
  assert.equal(auth.searchParams.get("response_type"), "code");
  assert.equal(auth.searchParams.get("redirect_uri"), redirectUri);
  assert.equal(auth.searchParams.get("code_challenge"), createHash("sha256").update(state.upstream[0].body.code_verifier).digest("base64url"));
  assert.equal(auth.searchParams.has("client_secret"), false);
  assert.equal(JSON.stringify(data).includes("persistent-refresh"), false);
  assert.equal((await stat(state.tokenPath)).mode & 0o777, 0o600);
  assert.equal((await stat(join(state.tokenPath, ".."))).mode & 0o777, 0o700);
  await state.restart();
  assert.equal((await state.request("/token")).status, 200);
  assert.equal(state.upstream.at(-1).body.grant_type, "refresh_token");
  assert.equal(state.upstream.at(-1).body.refresh_token, "persistent-refresh");
});

test("expiry and concurrent requests refresh once, invalidation preserves refresh credential", async t => {
  const state = await setup(t);
  await state.authorize();
  state.advance(3600000);
  const results = await Promise.all(Array.from({ length: 5 }, () => state.request("/token").then(r => r.json())));
  assert.ok(results.every(r => r.token === "token-2"));
  assert.equal(state.upstream.length, 2);
  await state.request("/invalidate", { token: "old-token" });
  await state.request("/token");
  assert.equal(state.upstream.length, 2);
  await state.request("/invalidate", { token: "token-2" });
  await state.request("/token");
  assert.equal(state.upstream.length, 3);
  assert.equal(JSON.parse(await readFile(state.tokenPath)).refreshToken, "persistent-refresh");
});

test("transient refresh errors preserve credentials; invalid_grant requires consent", async t => {
  const state = await setup(t);
  await state.authorize();
  state.advance(3600000);
  state.behavior(() => Response.json({ error: "temporarily_unavailable" }, { status: 503 }));
  assert.equal((await state.request("/token")).status, 502);
  assert.equal(JSON.parse(await readFile(state.tokenPath)).refreshToken, "persistent-refresh");
  state.behavior(() => { throw new Error("offline"); });
  assert.equal((await state.request("/token")).status, 502);
  assert.equal(JSON.parse(await readFile(state.tokenPath)).refreshToken, "persistent-refresh");
  state.behavior(() => Response.json({ error: "invalid_grant" }, { status: 400 }));
  const response = await state.request("/token");
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, "authorization_required");
  await assert.rejects(readFile(state.tokenPath), { code: "ENOENT" });
});

test("rejects website origins, DNS rebinding, absent headers and wrong redirect IDs", async t => {
  const state = await setup(t);
  for (const headers of [{ Origin: "https://evil.example" }, { Origin: "null" }, { Origin: "" },
    { Host: "evil.example" }, { "X-PIT-Drive": "" }]) {
    assert.equal((await state.request("/token", {}, headers)).status, 403);
  }
  assert.equal((await state.request("/prepare", { redirectUri: "https://evil.example" })).status, 400);
  assert.equal(state.upstream.length, 0);
});

test("state is short-lived and single use; invalid exchanges never call Google", async t => {
  const state = await setup(t);
  assert.equal((await state.request("/exchange", { state: "wrong", code: "code" })).status, 400);
  const first = await (await state.request("/prepare", { redirectUri })).json();
  state.advance(300001);
  assert.equal((await state.request("/exchange", { state: first.state, code: "code" })).status, 400);
  assert.equal(state.upstream.length, 0);
  const { prepared } = await state.authorize();
  assert.equal((await state.request("/exchange", { state: prepared.state, code: "code" })).status, 400);
  assert.equal(state.upstream.length, 1);
});

test("missing refresh token or denied Drive scope never persist credentials", async t => {
  const state = await setup(t);
  for (const data of [
    { access_token: "token", token_type: "Bearer", expires_in: 3600, scope: DRIVE_SCOPE },
    { access_token: "token", token_type: "Bearer", expires_in: 3600, scope: "openid", refresh_token: "refresh" }
  ]) {
    state.behavior(() => Response.json(data));
    const prepared = await (await state.request("/prepare", { redirectUri })).json();
    assert.equal((await state.request("/exchange", { state: prepared.state, code: "code" })).status, 502);
    await assert.rejects(readFile(state.tokenPath), { code: "ENOENT" });
  }
});

test("disconnect revokes using refresh token even with expired access token; failures preserve retry", async t => {
  const state = await setup(t);
  await state.authorize();
  state.advance(3600000);
  state.behavior(() => Response.json({}, { status: 503 }));
  assert.equal((await state.request("/disconnect")).status, 502);
  assert.equal(JSON.parse(await readFile(state.tokenPath)).refreshToken, "persistent-refresh");
  state.behavior(() => Response.json({}));
  assert.equal((await state.request("/disconnect")).status, 200);
  assert.equal(state.upstream.at(-1).url, "https://oauth2.googleapis.com/revoke");
  assert.equal(state.upstream.at(-1).body.token, "persistent-refresh");
  assert.equal((await state.request("/token")).status, 401);
  await assert.rejects(readFile(state.tokenPath), { code: "ENOENT" });
});
