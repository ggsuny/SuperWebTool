import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createBroker } from "./lib/drive-auth-broker.mjs";
import { googleFetch } from "./lib/google-fetch.mjs";

const directory = join(homedir(), "Library", "Application Support", "Page Inline Translator", "drive-auth");
try {
  const config = JSON.parse(await readFile(join(directory, "config.json"), "utf8"));
  const server = createBroker({ config, tokenPath: join(directory, "tokens.json"), fetchImpl: googleFetch });
  server.on("error", () => {
    console.error("Drive 自动续期服务启动失败：请检查 3219 端口是否被占用。");
    process.exit(1);
  });
  server.listen(3219, "127.0.0.1", () => console.log("Drive 自动续期服务已启动（仅本机 127.0.0.1:3219）。"));
  for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => server.close(() => process.exit(0)));
} catch {
  console.error("Drive 自动续期服务尚未配置，请运行 npm run drive:setup。");
  process.exit(1);
}
