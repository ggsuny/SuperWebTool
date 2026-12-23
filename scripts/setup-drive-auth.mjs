import { readFile, mkdir, writeFile, chmod, copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { privateWrite } from "./lib/drive-auth-broker.mjs";
import { WEB_OAUTH_CLIENT_ID } from "../src/drive-web-auth.mjs";

const directory = join(homedir(), "Library", "Application Support", "Page Inline Translator", "drive-auth");
const defaultId = "jnpgmmffoenjpppbmmmpodjhacnejofc";
const args = process.argv.slice(2);
const value = flag => { const i = args.indexOf(flag); return i < 0 ? undefined : args[i + 1]; };
const xml = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

async function promptCredentials() {
  if (!process.stdin.isTTY) throw new Error("请在本机终端运行 npm run drive:setup，或使用 --credentials 指定本机 JSON 文件。");
  // Mute terminal echo only while the secret is entered; it never enters shell history.
  let muted = false;
  const output = new Writable({ write(chunk, encoding, callback) { if (!muted) process.stdout.write(chunk, encoding); callback(); } });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  try {
    const clientId = (await rl.question(`Web application Client ID（回车使用当前 ${WEB_OAUTH_CLIENT_ID}）：\n`)).trim() || WEB_OAUTH_CLIENT_ID;
    process.stdout.write("Client Secret（输入时隐藏）：");
    muted = true;
    const clientSecret = (await rl.question("")).trim();
    muted = false;
    process.stdout.write("\n");
    return { clientId, clientSecret };
  } finally { muted = false; rl.close(); }
}

try {
  if (process.platform !== "darwin") throw new Error("此安装入口用于 macOS。");
  let credentials;
  if (value("--credentials")) {
    const source = JSON.parse(await readFile(resolve(value("--credentials")), "utf8"));
    if (!source.web) throw new Error("请选择 Web application 客户端配置，不能使用 Chrome extension 客户端。");
    credentials = { clientId: source.web.client_id, clientSecret: source.web.client_secret };
  } else credentials = await promptCredentials();
  const extensionId = value("--extension-id") || defaultId;
  if (!/^[0-9]+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(credentials.clientId || "")
    || !credentials.clientSecret || !/^[a-p]{32}$/.test(extensionId)) throw new Error("Client ID、Secret 或插件 ID 无效，请重新配置。");
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  await privateWrite(join(directory, "config.json"), { ...credentials, extensionId });
  const label = "com.page-inline-translator.drive-auth";
  const agentDirectory = join(homedir(), "Library", "LaunchAgents");
  await mkdir(agentDirectory, { recursive: true });
  const plist = join(agentDirectory, `${label}.plist`);
  // LaunchAgents run a private installed copy, avoiding Documents access prompts
  // and keeping startup independent of the unpacked extension's location.
  const script = join(directory, "drive-auth-server.mjs");
  await mkdir(join(directory, "lib"), { recursive: true, mode: 0o700 });
  await copyFile(fileURLToPath(new URL("./drive-auth-server.mjs", import.meta.url)), script);
  await copyFile(fileURLToPath(new URL("./lib/drive-auth-broker.mjs", import.meta.url)), join(directory, "lib", "drive-auth-broker.mjs"));
  await copyFile(fileURLToPath(new URL("./lib/google-fetch.mjs", import.meta.url)), join(directory, "lib", "google-fetch.mjs"));
  await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>${label}</string>
<key>ProgramArguments</key><array><string>${xml(process.execPath)}</string><string>${xml(script)}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>30</integer>
<key>StandardOutPath</key><string>${xml(join(directory, "service.log"))}</string>
<key>StandardErrorPath</key><string>${xml(join(directory, "service.log"))}</string>
</dict></plist>\n`, { mode: 0o600 });
  const domain = `gui/${process.getuid()}`;
  try { execFileSync("launchctl", ["bootout", `${domain}/${label}`], { stdio: "ignore" }); } catch {}
  // launchd may still be removing the old job after bootout has returned.
  for (let attempt = 0; ; attempt++) {
    try { execFileSync("launchctl", ["bootstrap", domain, plist], { stdio: "pipe" }); break; }
    catch {
      if (attempt >= 5) throw new Error("自启动服务注册失败，请检查 LaunchAgent 权限后重新运行安装。");
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  console.log("本机自动续期服务已安装并启动，登录 Mac 后会自动运行。");
  console.log(`请确认网页 OAuth 客户端登记回调：https://${extensionId}.chromiumapp.org/google-drive`);
  console.log("然后在 Dia 重载扩展，点击一次「授权 Google Drive」。Secret 和刷新令牌仅保存在扩展目录外的私有目录。");
  console.log("Google Cloud 的 External + Testing 会使 Drive 刷新令牌 7 天后过期；需要切换 In production 才能避免此测试期限。");
} catch (error) {
  // Never print upstream errors or credential files, which may include secrets.
  console.error(error instanceof SyntaxError ? "配置 JSON 格式无效，请检查下载的网页客户端配置文件。"
    : error.code ? "安装失败，请检查配置文件路径及本机 LaunchAgent 权限。" : error.message);
  process.exitCode = 1;
}
