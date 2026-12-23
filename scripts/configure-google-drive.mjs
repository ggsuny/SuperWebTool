import { readFile, writeFile } from "node:fs/promises";
import { WEB_OAUTH_CLIENT_ID } from "../src/drive-web-auth.mjs";
const clientId = process.argv[2] || WEB_OAUTH_CLIENT_ID;
if (!/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(clientId)) {
  console.error("用法：node scripts/configure-google-drive.mjs <Google OAuth Client ID>；Dia 自动续期请运行 npm run drive:setup");
  process.exit(1);
}
const path = new URL("../manifest.json", import.meta.url);
const manifest = JSON.parse(await readFile(path, "utf8"));
manifest.oauth2 = { client_id: clientId, scopes: ["https://www.googleapis.com/auth/drive"] };
await writeFile(path, JSON.stringify(manifest, null, 2) + "\n");
console.log("已写入 OAuth Client ID。请重新加载扩展，再到插件设置中点击「授权 Google Drive」。");
