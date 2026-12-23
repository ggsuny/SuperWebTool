import test from "node:test";
import assert from "node:assert/strict";
import { connectDrive, disconnectDrive, driveStatus, uploadMarkdown, NOTES_FOLDER_ID } from "../src/google-drive.mjs";

const scope = "https://www.googleapis.com/auth/drive";
const folder = { id: NOTES_FOLDER_ID, name: "Notes", mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: true } };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });
function setup(handler = () => json(folder)) {
  const auth = [], removed = [], calls = [];
  globalThis.chrome = {
    runtime: { id: "test-extension-id", getManifest: () => ({ oauth2: { client_id: "123-test.apps.googleusercontent.com" } }) },
    identity: {
      getAuthToken: async (options) => { auth.push(options); return { token: `test-token-${auth.length}`, grantedScopes: [scope] }; },
      removeCachedAuthToken: async (options) => { removed.push(options); }
    }
  };
  globalThis.fetch = async (url, init = {}) => { calls.push({ url: String(url), init }); return handler(String(url), init, calls.length); };
  return { auth, removed, calls };
}

test("connect explicitly requests interactive authorization and verifies the fixed folder", async () => {
  const state = setup();
  assert.equal((await connectDrive()).connected, true);
  assert.equal(state.auth[0].interactive, true);
  assert.ok(state.calls[0].url.includes(`/files/${NOTES_FOLDER_ID}?`));
  assert.ok(state.calls[0].init.headers.Authorization.startsWith("Bearer "));
});

test("missing configuration and cancelled consent are actionable failures", async () => {
  setup();
  chrome.runtime.getManifest = () => ({ oauth2: { client_id: "YOUR_GOOGLE_OAUTH_CLIENT_ID.apps.googleusercontent.com" } });
  await assert.rejects(connectDrive(), /Client ID/);
  setup();
  chrome.identity.getAuthToken = async () => { throw new Error("cancelled"); };
  await assert.rejects(connectDrive(), /授权未完成/);
  assert.equal((await driveStatus()).connected, false);
});

test("denied scope, read-only folder, trashed folder and inaccessible folder block writes", async () => {
  setup();
  chrome.identity.getAuthToken = async () => ({ token: "test", grantedScopes: [] });
  await assert.rejects(connectDrive(), /授权未完成/);
  for (const target of [{ ...folder, capabilities: { canAddChildren: false } }, { ...folder, trashed: true }, { ...folder, id: "different" }]) {
    const state = setup(() => json(target));
    await assert.rejects(uploadMarkdown("笔记.md", "正文"), /不可写/);
    assert.equal(state.calls.filter(({ init }) => init.method === "POST").length, 0);
  }
  setup(() => json({ error: { message: "forbidden" } }, 403));
  await assert.rejects(uploadMarkdown("笔记.md", "正文"), /无法访问/);
});

test("pagination, Chinese filename, BOM and Markdown survive multipart upload; target parent is fixed", async () => {
  let uploads = 0, lists = 0;
  const markdown = "\uFEFF# 标题\n\n我的 **笔记**\n";
  setup(async (url, init) => {
    if (url.includes("/upload/")) {
      uploads++;
      const body = await init.body.text();
      assert.ok(body.includes(markdown));
      const metadata = JSON.parse(body.split("\r\n\r\n")[1].split("\r\n")[0]);
      assert.deepEqual(metadata.parents, [NOTES_FOLDER_ID]);
      assert.equal(metadata.name, "中文笔记 (2).md");
      assert.equal(metadata.mimeType, "text/markdown");
      assert.ok(init.headers["Content-Type"].startsWith("multipart/related; boundary="));
      return json({ id: "created-file", name: metadata.name, parents: metadata.parents });
    }
    if (url.includes("/files?")) {
      lists++;
      return url.includes("pageToken=next")
        ? json({ files: [{ name: "中文笔记 (1).md" }] })
        : json({ nextPageToken: "next", files: [{ name: "中文笔记.md" }] });
    }
    return json(folder);
  });
  const result = await uploadMarkdown("中文笔记.md", markdown);
  assert.equal(result.filename, "中文笔记 (2).md");
  assert.equal(uploads, 1);
  assert.equal(lists, 2);
  assert.ok(!("token" in result));
});

test("401 removes expired token and retries once; repeated 401 fails", async () => {
  let count = 0;
  const state = setup(() => ++count === 1 ? json({}, 401) : json(folder));
  assert.equal((await driveStatus()).connected, true);
  assert.equal(state.removed.length, 1);
  assert.notEqual(state.calls[0].init.headers.Authorization, state.calls[1].init.headers.Authorization);
  const expired = setup(() => json({}, 401));
  assert.equal((await driveStatus()).connected, false);
  assert.equal(expired.calls.length, 2);
});

test("ambiguous network upload failure is not retried, and queue recovers for the next save", async () => {
  let uploads = 0;
  setup((url) => {
    if (url.includes("/upload/")) {
      uploads++;
      if (uploads === 1) throw new TypeError("network lost");
      return json({ id: "saved", name: "note.md", parents: [NOTES_FOLDER_ID] });
    }
    return json(url.includes("/files?") ? { files: [] } : folder);
  });
  await assert.rejects(uploadMarkdown("note.md", "content"), /无法确认/);
  assert.equal(uploads, 1);
  assert.equal((await uploadMarkdown("note.md", "content")).fileId, "saved");
});

test("simultaneous saves serialize duplicate allocation", async () => {
  const names = [];
  setup(async (url, init) => {
    if (url.includes("/upload/")) {
      const body = await init.body.text();
      const metadata = JSON.parse(body.split("\r\n\r\n")[1].split("\r\n")[0]);
      names.push(metadata.name);
      return json({ id: `file-${names.length}`, name: metadata.name, parents: [NOTES_FOLDER_ID] });
    }
    return json(url.includes("/files?") ? { files: names.map(name => ({ name })) } : folder);
  });
  await Promise.all([uploadMarkdown("note.md", "first"), uploadMarkdown("note.md", "second")]);
  assert.deepEqual(names, ["note.md", "note (1).md"]);
});

test("upload confirmation must name the correct parent; incomplete listing fails before upload", async () => {
  setup(url => json(url.includes("/upload/") ? { id: "wrong", parents: ["other-folder"] } : url.includes("/files?") ? { files: [] } : folder));
  await assert.rejects(uploadMarkdown("note.md", "content"), /无法确认/);
  const state = setup(url => json(url.includes("/files?") ? { incompleteSearch: true } : folder));
  await assert.rejects(uploadMarkdown("note.md", "content"), /不完整/);
  assert.equal(state.calls.some(({ url }) => url.includes("/upload/")), false);
});

test("disconnect revokes authorization and clears Chrome cache without exposing token in URL", async () => {
  const state = setup(() => json({}));
  assert.equal((await disconnectDrive()).connected, false);
  assert.equal(state.calls[0].url, "https://oauth2.googleapis.com/revoke");
  assert.equal(state.calls[0].init.method, "POST");
  assert.equal(state.removed.length, 1);
  setup(() => json({}, 500));
  await assert.rejects(disconnectDrive(), /未能撤销/);
});

test("existing background save preserves generated filename, export options and BOM when delegating to Drive", async () => {
  const { readFile } = await import("node:fs/promises");
  const { default: vm } = await import("node:vm");
  const source = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
  const start = source.indexOf("async function saveMarkdownNote(");
  const end = source.indexOf("\nasync function buildOriginalSummaryForNote", start);
  let uploaded;
  let local;
  const options = { saveNote: true, saveUrl: true, saveOriginal: false };
  const context = vm.createContext({
    normalizeGeneratedNoteTitle: (title) => title,
    buildMeaningfulNoteTitle: () => { throw new Error("unexpected title fallback"); },
    buildMarkdownNote: (page, note, passed, title) => {
      assert.equal(passed, options);
      assert.equal(note, "我的笔记");
      assert.equal(title, "原来的标题");
      assert.equal(page.url, "https://example.com/article");
      return "# 原来的标题\n\n我的笔记\n";
    },
    cleanMarkdownForExport: value => value,
    makeMarkdownFilename: title => `${title}.md`,
    uploadMarkdown: async (filename, markdown) => { uploaded = { filename, markdown }; return { filename }; },
    saveLocalMarkdown: async (filename, markdown) => { local = { filename, markdown }; return { filename }; }
  });
  vm.runInContext(source.slice(start, end), context);
  await context.saveMarkdownNote({ noteTitle: "原来的标题", url: "https://example.com/article" }, " 我的笔记 ", options);
  assert.deepEqual(uploaded, { filename: "原来的标题.md", markdown: "\uFEFF# 原来的标题\n\n我的笔记\n" });
  assert.deepEqual(local, uploaded);
});
