import { execFile } from "node:child_process";

function run(file, args, options = {}, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { maxBuffer: 1024 * 1024, ...options }, (error, stdout) => {
      // Do not forward curl stderr or command arguments to logs/errors.
      if (error) reject(new Error("Google transport unavailable"));
      else resolve(stdout);
    });
    child.stdin.on("error", () => {});
    child.stdin.end(input);
  });
}

// Node fetch does not automatically follow macOS system proxies. curl handles
// HTTPS CONNECT and certificate verification; form secrets go through stdin.
export function createGoogleFetch(runCommand = run) {
 return async function googleFetch(url, options) {
  // These Google endpoints are also used by Chromium's Gaia client. This
  // network can reach www.googleapis.com, but resets oauth2.googleapis.com.
  const endpoints = {
    "https://oauth2.googleapis.com/token": "https://www.googleapis.com/oauth2/v4/token",
    "https://oauth2.googleapis.com/revoke": "https://accounts.google.com/o/oauth2/revoke"
  };
  if (!Object.hasOwn(endpoints, url)) {
    throw new Error("Unsupported Google endpoint");
  }
  const args = ["--silent", "--show-error", "--request", "POST", "--connect-timeout", "10", "--max-time", "25",
    "--header", "Content-Type: application/x-www-form-urlencoded", "--data-binary", "@-",
    "--write-out", "\n%{http_code}", "--url", endpoints[url]];
  const settings = await runCommand("/usr/sbin/scutil", ["--proxy"]);
  const field = name => settings.match(new RegExp(`^\\s*${name} : (.+)$`, "m"))?.[1]?.trim();
  if (field("HTTPSEnable") === "1") {
    const host = field("HTTPSProxy"), port = field("HTTPSPort");
    if (!host || !/^[\w.:[\]-]+$/.test(host) || !/^\d+$/.test(port || "")) throw new Error("Invalid system proxy");
    args.push("--proxy", `http://${host}:${port}`, "--noproxy", "");
  }
  const output = await runCommand("/usr/bin/curl", args, { signal: options.signal }, options.body.toString());
  const separator = output.lastIndexOf("\n");
  const status = Number(output.slice(separator + 1));
  if (separator < 0 || status < 200 || status > 599) throw new Error("Invalid Google response");
  return new Response(output.slice(0, separator), { status, headers: { "Content-Type": "application/json" } });
 };
}
export const googleFetch = createGoogleFetch();
