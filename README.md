# Page Inline Translator

一个轻量 Chrome/Edge 扩展，用于在英文网页原页面内翻译中文。支持两种模式：

- **段落下方增加中文**：保留原文，在每个正文块下方追加中文翻译。
- **替换原文**：将正文块临时替换为中文，并保留恢复原文能力。

扩展优先保持原有页面布局和风格，不会改写整页 HTML，也会跳过导航、表单、代码块、隐藏元素等容易破坏体验的区域。

## 安装

1. 打开 Chrome 的 `chrome://extensions/`。
2. 开启右上角「开发者模式」。
3. 点击「加载已解压的扩展程序」。
4. 选择本目录：`/Users/ericlau/Documents/chrome翻译插件`。

## 推荐本地免费模型

如果你用 MacBook Pro，不建议下载很大的模型。推荐先用 Ollama 的小模型：

```sh
brew install ollama
ollama serve
ollama pull qwen3.5:4b
```

扩展默认配置：

- Provider: `本地 Ollama`
- Base URL: `http://localhost:11434`
- Model: `qwen3.5:4b`

选择 `本地 Ollama` 时，扩展会自动读取 `http://localhost:11434/api/tags`，把已经下载安装的模型显示为下拉选项。

如果想更轻量，可以试 `qwen:latest`；如果更重视质量，可以试 `translategemma:12b`。

## 修复 Ollama 403

如果翻译时报 `Ollama request failed: 403`，说明 Ollama 拒绝了 Chrome 扩展来源。执行下面命令后，完全退出并重新打开 Ollama：

```sh
launchctl setenv OLLAMA_ORIGINS 'chrome-extension://*,http://localhost:*,http://127.0.0.1:*'
```

如果你习惯从终端启动 Ollama，也可以用项目里的脚本：

```sh
chmod +x scripts/start-ollama-for-extension.sh
./scripts/start-ollama-for-extension.sh
```

## 在线免费额度 API

选择「OpenAI-compatible API」即可使用 Groq 的默认配置。地址为 `https://api.groq.com/openai/v1`，模型为 `openai/gpt-oss-20b`。在 Groq 控制台创建 API Key 后填入扩展设置。Free 套餐的实际额度可在组织的 Limits 页面查看。地址和模型也可改为其他兼容 `/v1/chat/completions` 的服务。[创建 Groq API Key](https://console.groq.com/keys) · [查看 Groq 限额](https://console.groq.com/settings/limits)

### 蚂蚁百灵 AI

1. 在[百灵 API 控制台](https://chat.ant-ling.com/)创建 API Key。
2. 打开扩展的「设置」，将「翻译后端」切换为「蚂蚁百灵 AI」。
3. 填写 API Key；接口地址默认是 `https://api.ant-ling.com/v1`，模型默认是 `Ling-3.0-flash`，也可以填写账号可用的其他模型 ID。
4. 设置自动保存，点击「翻译」即可使用百灵；网页内阅读面板和弹窗都支持配置，切换后端会记住各自的地址、模型和密钥。

百灵支持流式和批量翻译，页面总结和 Ask 也会使用当前选中的后端。为提高响应速度，百灵请求默认关闭思考模式。接口格式参见[百灵官方文档](https://developer.ant-ling.com/zh-CN/docs/api-reference/chat/openai)。

如果在线 API 请求失败、被限流或不可用，扩展会自动尝试本地 Ollama 默认配置作为兜底。

## 使用建议

- 点击扩展图标只会打开网页右侧的一个「页面阅读助手」面板。顶部提供「翻译」和「保存」按钮；标签页按阅读流程依次为「笔记 → Ask → 问笔记 → 发帖 → 设置」。进入 Ask 会先展示当前页面总结，再可继续提问。
- 普通阅读推荐「段落下方增加中文」，最不容易影响原网页排版。
- 想快速扫读时用「替换原文」。
- 每次把普通笔记、网页标记或 hover 笔记发送到“我的笔记”后，会使用当前选择的 LLM 删除重复内容。hover 笔记会同时保存对应段落，并在下一行缩进展示笔记。
- 保存 Markdown 时会提取网页主要正文，自动生成“原文总结”并放在“我的笔记”之后、“网页原文”之前；若当前本地或云端 LLM 可用，会根据页面内容生成简短关键词标题作为 Markdown 标题和文件名，否则使用网页标题。导出前还会移除不可见字符、空标记和纯装饰分隔符。

## 本地 Markdown 笔记问答

项目内置一个本地 Node 问答服务，可以扫描你指定目录下的 `.md` / `.markdown` 文件，并通过本地 Ollama 或 OpenAI-compatible API 回答问题。

启动服务：

```bash
npm run qa
```

默认地址是：

```text
http://localhost:3218
```

两种入口都支持：

- 直接打开 `http://localhost:3218`，在网页里设置 Markdown 笔记目录并提问。
- 点击 Chrome 扩展图标，在页面右侧的「页面阅读助手」里打开「问笔记」标签，填写本地问答服务地址，点击「选择目录」选中笔记目录，然后点击「重新索引」或直接提问。

服务会把配置保存在项目目录的 `.local-qa-config.json`。如果想用环境变量临时覆盖：

```bash
NOTES_DIR="/Users/you/notes" LLM_MODEL="qwen3.5:4b" npm run qa
```

当前版本使用轻量关键词检索，会优先把相关 Markdown 片段交给模型回答，并在回答末尾列出来源文件、材料时间和可点击的本地源文件链接。材料时间优先读取 frontmatter 里的 `updated`、`date`、`created` 等字段；没有这些字段时使用文件修改时间。后续如果笔记量很大，可以再升级为向量索引。

## 开发时自动重载

先手动刷新一次扩展，让自动重载代码生效。之后在项目目录运行：

```bash
./scripts/watch-extension.sh
```

保持终端窗口运行，修改 JavaScript、CSS、HTML、JSON 或图标文件后，扩展和当前已打开的普通网页会自动刷新。
- 如果页面内容很多，第一次翻译会分批进行，状态会显示在页面阅读助手内。
- `qwen3.5:4b` 是当前推荐的实时翻译默认模型，兼顾速度和质量。追求更高质量时可以在 Ollama 下拉框里选择 `translategemma:12b`；追求更快响应时可以选择更小的已安装模型。

## Arc 快捷键

Arc 基于 Chromium，但它有自己的快捷键和扩展快捷键作用域。若默认的 `Alt+Shift+O/T/N` 或页面内标记快捷键不生效，先打开 `arc://extensions/shortcuts`，检查本扩展的快捷键是否被 Arc 分配，并把作用域从浏览器内改成可用的全局/扩展作用域；如果仍冲突，换成不被 Arc 占用的组合键，例如 `Command+Shift+O/T/N`。macOS 下 Chrome 扩展命令可以使用 `Command`；如果要用 Control，需要在 manifest 的 mac 快捷键里写 `MacCtrl`。

## Markdown 保存位置与 Google Drive 授权

所有笔记保存入口（顶部保存、快捷键、未保存提示、Ask 和弹出页）统一在 Chrome 插件内授权后，上传到 [Google Drive Notes](https://drive.google.com/drive/folders/11aUi4i0rCYJjFp5VhbJiTd84RSXJYM_j)。文件保持 `.md` 格式，标题、正文和文件名生成规则沿用原逻辑；重名时追加 ` (1)` 等编号，不覆盖旧笔记。保存时还会在本机保存相同 Markdown 内容，默认放在浏览器下载目录下的 `page-notes`。在页面阅读助手或弹出页的「设置」中点击「本地保存位置」，再点击「选择文件夹 / 重新授权」，即可选择任意本地文件夹。浏览器只向插件提供文件夹名称，设置页以该名称确认选择。所选目录仅保存在当前浏览器本机，授权失效时需在此页面重新选择。点击「使用下载目录」可恢复默认位置。

云端与本地分别执行保存，同名文件均另存为带编号的新文件。只有两处均保存成功才清除草稿。部分保存失败时会显示已成功的位置并保留草稿，重试前可检查对应目录以避免重复。保存不依赖本地问答服务或 Drive 桌面同步。

### Dia 自动续期授权（本机后台服务）

默认网页客户端已改成授权码流程（`response_type=code`、`access_type=offline`、PKCE）。插件通过 `chrome.identity.launchWebAuthFlow` 完成首次登录，本机 Node 服务保存刷新令牌，按需自动换取访问令牌。Dia 重启、扩展重载或服务重启后无需因短期访问令牌过期而再次授权；服务不可用或网络暂时失败不会打开新的授权窗口。原来的临时网页令牌无法转换为刷新令牌，升级后需要首次重新授权一次。

项目 `Chrome Notes`（`enduring-fold-513122-n1`）使用 Google Drive API。先在 Google Cloud 确认 OAuth 客户端类型为 **Web application**，并登记下列 **Authorized redirect URI**（以 Dia 扩展管理页显示的实际 ID 为准）：

```text
https://jnpgmmffoenjpppbmmmpodjhacnejofc.chromiumapp.org/google-drive
```

不需要部署该回调网页，Chrome Identity 会截获回调。网页客户端的 Secret 不能放进插件。即使控制台没有 JSON 下载按钮，也可以使用 Client ID 和 Client Secret 手动配置：

1. 在本项目目录的本机终端执行 `npm run drive:setup`（macOS、Node 18+）。
2. 输入 Web application Client ID，以及 Google Cloud 显示的 Client Secret。Secret 输入隐藏，不会进入 shell 历史或聊天。若无法再次查看旧 Secret，请在 Google Cloud 创建新的 Secret 或网页客户端。更换客户端时同样登记上述回调。
3. 安装程序将配置和服务程序保存到 `~/Library/Application Support/Page Inline Translator/drive-auth/`（配置文件为 `config.json`），并安装 `~/Library/LaunchAgents/com.page-inline-translator.drive-auth.plist`，登录 Mac 后自动启动。服务只监听 `127.0.0.1:3219`，只接受所配置扩展来源的请求。Node 安装路径变化或本机服务代码升级后重新运行安装程序。
4. 在 Dia 的扩展管理页重新加载插件，刷新网页，再到插件设置点击一次「授权 Google Drive」。授权账号必须具有 Notes 文件夹写入权限。若项目仍是 Testing，也需要将账号加入测试用户。
5. 后续保存笔记会自动续期。无需每次点击授权；再次点击连接也会优先使用已有凭据。

如已下载 JSON，可运行 `npm run drive:setup -- --credentials "/绝对路径/client_secret.json"`。实际插件 ID 不同时添加 `--extension-id 实际插件ID`，并登记对应 HTTPS 回调。后台服务从本机配置读取 Client ID，使用其他网页客户端时无需将 Secret 或新 ID 写入扩展代码；扩展保持仓库默认网页授权模式即可。`scripts/configure-google-drive.mjs` 仅用于旧 manifest 客户端配置，不作为本服务安装入口。

**避免每 7 天重新授权：** Google Cloud 的 External + Testing 状态下，包含 Drive scope 的刷新令牌会在 7 天后失效。需要将应用切换至 **In production**；该操作不等于完成 OAuth 验证，公开发布及 restricted scope 仍需遵循 Google 的验证要求。切换后重新授权以获取新的刷新令牌。用户撤销权限、Google 安全策略或长期未使用等情况仍可能导致重新授权，无法保证永久有效。

本机服务通过 macOS 自带 curl 和系统 HTTPS 代理连接 Google，Secret、授权码和刷新令牌通过标准输入传递，不出现在进程命令参数中。服务使用 Google 的 `www.googleapis.com/oauth2/v4/token` 和 `accounts.google.com/o/oauth2/revoke` 端点，避免当前网络对 `oauth2.googleapis.com` 的连接重置。

刷新令牌保存在同一私有目录的 `tokens.json`（目录权限 0700、文件 0600），不保存在扩展 storage、同步设置或内容脚本中；仅短期访问令牌交给插件后台访问 Drive。服务日志为该目录内的 `service.log`，不记录 Secret、授权码或令牌。检查状态可运行 `launchctl print gui/$(id -u)/com.page-inline-translator.drive-auth`；手动前台运行可用 `npm run drive:server`（先停止已运行的 LaunchAgent，避免端口冲突）。

点击「断开授权」由本机服务向 Google 撤销刷新令牌，然后清理本机凭据，即使访问令牌已过期也能操作。撤销可能同时影响同一 OAuth 应用的其他会话；撤销失败时保留凭据供重试。取消授权或上传失败不会清除笔记草稿，上传结果不明时不自动重试，以减少重复文件，请先检查 Notes 文件夹。

卸载自启动服务（不撤销 Google 授权、不删除本机凭据）：

```bash
launchctl bootout "gui/$(id -u)/com.page-inline-translator.drive-auth"
rm "$HOME/Library/LaunchAgents/com.page-inline-translator.drive-auth.plist"
```

如需完全断开，请先在插件里点击「断开授权」或到 Google 账号中撤销该应用，再删除上述本机私有目录。项目保留 Chrome 原生 `getAuthToken` 分支供旧客户端测试，Dia 默认走本机自动续期服务。

当前实现请求 `https://www.googleapis.com/auth/drive` 权限，以访问用户指定的已有文件夹，并检查其中的同名文件。这个权限在 Google 同意页显示为整个 Drive 的访问权限；代码仅向上面的固定文件夹写入。`drive.file` 不能仅凭文件夹链接获得该已有目录的访问权，需要额外的 Google Picker 选择流程。若将应用面向公众发布，需按 Google 要求完成此 restricted scope 的验证；个人测试仍需正确配置测试用户。

授权窗口由 Chrome Identity 管理。短期令牌到期或 Drive 返回 401 时，由本机服务使用刷新令牌自动续期；仅在首次连接或刷新凭据失效时需要用户再次授权。

自动续期与有效期参考：[Google 离线授权](https://developers.google.com/identity/protocols/oauth2/web-server)、[刷新令牌失效规则](https://developers.google.com/identity/protocols/oauth2/#expiration)。

官方说明：[Chrome OAuth](https://developer.chrome.com/docs/extensions/how-to/integrate/oauth)、[Drive 权限范围](https://developers.google.com/workspace/drive/api/guides/api-specific-auth)、[文件上传](https://developers.google.com/workspace/drive/api/guides/manage-uploads)。

验证：`node --test tests/*.test.mjs`。测试覆盖原生与 HTTPS 授权、回调和 state 校验、令牌过期、上传、同名编号和失败保留。模拟测试不代替实际浏览器中登录和上传验证。
