import test from "node:test";
import assert from "node:assert/strict";
import { createWebAuth, WEB_OAUTH_CLIENT_ID, DRIVE_AUTH_BROKER } from "../src/drive-web-auth.mjs";
import { connectDrive, driveStatus, disconnectDrive, NOTES_FOLDER_ID } from "../src/google-drive.mjs";

const extensionId = "pdpajfjncbaecedaejcaihjgimdjakpl";
const redirect = `https://${extensionId}.chromiumapp.org/google-drive`;
function setup(transform = url => url) {
  const calls = [], windows = [];
  let connected = false, token = "fake-1";
  globalThis.chrome = {
    runtime: { id: extensionId, getManifest: () => ({ oauth2: { client_id: WEB_OAUTH_CLIENT_ID } }) },
    identity: {
      getRedirectURL: () => redirect,
      getAuthToken: async () => { throw new Error("Native auth must not be used"); },
      launchWebAuthFlow: async options => {
        windows.push(options);
        const result = new URL(redirect);
        result.search = new URLSearchParams({ state: "random-state", code: "auth-code" });
        return transform(result).href;
      }
    }
  };
  globalThis.fetch = async (url, init) => {
    assert.ok(url.startsWith(DRIVE_AUTH_BROKER));
    calls.push({ path: new URL(url).pathname, body: JSON.parse(init.body) });
    assert.equal(init.headers["X-PIT-Drive"], "1");
    const path = new URL(url).pathname;
    if (path === "/token" && !connected) return Response.json({ code: "authorization_required", message: "首次授权" }, { status: 401 });
    if (path === "/prepare") {
      const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      auth.search = new URLSearchParams({ redirect_uri: redirect, response_type: "code", state: "random-state" });
      return Response.json({ url: auth.href, state: "random-state" });
    }
    if (path === "/exchange") connected = true;
    if (path === "/invalidate") token = "fake-2";
    if (path === "/disconnect") connected = false;
    return Response.json({ token, expiresAt: Date.now() + 3600000 });
  };
  return { calls, windows, auth: createWebAuth(), restore: () => { connected = true; } };
}

test("first consent exchanges an authorization code, subsequent instances never open login", async () => {
  const state = setup();
  assert.equal(await state.auth.getToken(true), "fake-1");
  assert.deepEqual(state.calls.map(c => c.path), ["/token", "/prepare", "/exchange"]);
  assert.deepEqual(state.calls[2].body, { code: "auth-code", state: "random-state" });
  assert.equal(await createWebAuth().getToken(), "fake-1");
  assert.equal(await state.auth.getToken(true), "fake-1");
  assert.equal(state.windows.length, 1);
  await state.auth.clearToken("fake-1");
  assert.equal(await state.auth.getToken(), "fake-2");
  assert.equal(state.windows.length, 1);
});

test("concurrent requests share one authorization flow", async () => {
  const state = setup();
  assert.deepEqual(await Promise.all([state.auth.getToken(true), state.auth.getToken(true)]), ["fake-1", "fake-1"]);
  assert.equal(state.windows.length, 1);
});

test("silent requests never open consent, temporary service failures never cause reauthorization", async () => {
  const state = setup();
  await assert.rejects(state.auth.getToken(), /首次授权/);
  assert.equal(state.windows.length, 0);
  globalThis.fetch = async () => { throw new Error("offline"); };
  await assert.rejects(state.auth.getToken(true), /本机授权服务/);
  assert.equal(state.windows.length, 0);
});

test("rejects wrong callback origin, path, fragments and duplicate or mismatched state", async () => {
  for (const transform of [
    url => { url.hostname = "attacker.example"; return url; },
    url => { url.pathname += "/extra"; return url; },
    url => { url.hash = "#extra"; return url; },
    url => { url.searchParams.set("state", "wrong"); return url; },
    url => { url.searchParams.append("state", "duplicate"); return url; },
    url => { url.searchParams.append("code", "duplicate"); return url; }
  ]) {
    const state = setup(transform);
    await assert.rejects(state.auth.getToken(true), /回调地址不匹配|state 不匹配|未返回授权码/);
    assert.ok(!state.calls.some(c => c.path === "/exchange"));
  }
});

test("cancelled consent never exchanges a code", async () => {
  const state = setup(url => { url.searchParams.set("error", "access_denied"); return url; });
  await assert.rejects(state.auth.getToken(true), /取消/);
  assert.ok(!state.calls.some(c => c.path === "/exchange"));
});

test("Drive retries 401 using refresh without opening a login, disconnect delegates to broker", async () => {
  const state = setup();
  state.restore();
  const brokerFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = async (url, init) => {
    if (url.startsWith(DRIVE_AUTH_BROKER)) return brokerFetch(url, init);
    requests++;
    if (requests === 2) return Response.json({}, { status: 401 });
    assert.equal(init.headers.Authorization, requests === 1 ? "Bearer fake-1" : "Bearer fake-2");
    return Response.json({ id: NOTES_FOLDER_ID, mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: true } });
  };
  assert.equal((await connectDrive()).connected, true);
  assert.equal((await driveStatus()).connected, true);
  assert.equal(state.windows.length, 0);
  assert.equal((await disconnectDrive()).connected, false);
  assert.equal(state.calls.at(-1).path, "/disconnect");
});
