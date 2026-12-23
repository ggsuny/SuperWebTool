import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { writeToDirectory, downloadMarkdown } from "../src/local-notes.mjs";

test("selected folder preserves Unicode and BOM, and allocates a new name without overwriting", async () => {
  const contents = new Map([["笔记.md", "old"]]);
  const directory = {
    name: "Notes", queryPermission: async () => "granted",
    async getFileHandle(name, options) {
      if (!options?.create && !contents.has(name)) throw new DOMException("missing", "NotFoundError");
      return { async createWritable() {
        let written;
        return { async write(value) { written = value; }, async close() { contents.set(name, written); } };
      } };
    }
  };
  const result = await writeToDirectory(directory, "笔记.md", "\uFEFF# 内容");
  assert.equal(result.filename, "笔记 (1).md");
  assert.equal(contents.get("笔记.md"), "old");
  assert.equal(contents.get(result.filename), "\uFEFF# 内容");
});

test("expired folder permission fails before creating a file", async () => {
  await assert.rejects(writeToDirectory({ queryPermission: async () => "prompt" }, "note.md", "text"), /重新授权/);
});

test("default downloads wait for completion and report an interruption", async () => {
  let listener;
  let request;
  globalThis.chrome = { downloads: {
    download: async options => { request = options; return 42; },
    onChanged: { addListener(fn) { listener = fn; }, removeListener() { listener = null; } },
    search: async () => [{ state: "complete" }]
  } };
  const result = await downloadMarkdown("note.md", "\uFEFF你好", "page-notes");
  assert.equal(request.filename, "page-notes/note.md");
  assert.equal(request.conflictAction, "uniquify");
  assert.equal(decodeURIComponent(request.url.split(",")[1]), "\uFEFF你好");
  assert.equal(result.downloadId, 42);
  assert.equal(listener, null);
  chrome.downloads.search = async () => [{ state: "interrupted" }];
  await assert.rejects(downloadMarkdown("note.md", "text", "page-notes"), /本地下载失败/);
  await assert.rejects(downloadMarkdown("note.md", "text", "../notes"), /子目录无效/);
  delete globalThis.chrome;
});

test("each destination is attempted on partial failure and the error reports which copy survived", async () => {
  const source = await readFile(new URL("../src/background.js", import.meta.url), "utf8");
  const start = source.indexOf("async function saveMarkdownNote(");
  const end = source.indexOf("\nasync function buildOriginalSummaryForNote", start);
  for (const failed of ["cloud", "local"]) {
    const attempts = [];
    const context = vm.createContext({
      normalizeGeneratedNoteTitle: title => title,
      buildMarkdownNote: () => "# note", cleanMarkdownForExport: value => value,
      makeMarkdownFilename: () => "note.md",
      uploadMarkdown: async () => {
        attempts.push("cloud");
        if (failed === "cloud") throw new Error("offline");
        return { filename: "note.md" };
      },
      saveLocalMarkdown: async () => {
        attempts.push("local");
        if (failed === "local") throw new Error("permission denied");
        return { filename: "note.md" };
      }
    });
    vm.runInContext(source.slice(start, end), context);
    await assert.rejects(context.saveMarkdownNote({ noteTitle: "note" }), error => {
      assert.match(error.message, /草稿已保留/);
      assert.match(error.message, failed === "cloud" ? /本地已保存/ : /Google Drive 已保存/);
      return true;
    });
    assert.deepEqual(attempts, ["cloud", "local"]);
  }
});
