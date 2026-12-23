const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const { test } = require('node:test');
const source = (file) => readFileSync(new URL(`../${file}`, `file://${__filename}`), 'utf8');

function background(fetch) {
  const event = { addListener() {} };
  const context = vm.createContext({
    chrome: {
      runtime: { onInstalled: event, onStartup: event, onMessage: event, onConnect: event },
      action: { onClicked: event }, commands: { onCommand: event }, contextMenus: { onClicked: event }
    }, fetch, AbortController, AbortSignal, TextDecoder, setTimeout, clearTimeout, console
  });
  // Translation tests run the background in a VM without its Drive module dependencies.
  vm.runInContext(source('src/background.js').replace(/^import .* from ["']\.\/(?:google-drive|local-notes)\.mjs["'];?\r?\n/gm, ''), context);
  return context;
}

const settings = { provider: 'antLing', apiKey: 'test-key' };

test('发帖翻译使用当前后端的地址、模型和密钥，并保留目标语言', async () => {
  for (const provider of ['ollama', 'openaiCompatible', 'antLing']) {
    const calls = [];
    const config = { provider, baseUrl: 'https://custom.example/v1', model: 'selected-model', apiKey: 'selected-key' };
    const app = background(async (url, options) => {
      const body = JSON.parse(options.body);
      calls.push({ url, options, body });
      return { ok: true, json: async () => provider === 'ollama'
        ? { message: { content: 'Bonjour !' } }
        : { choices: [{ message: { content: 'Bonjour !' } }] } };
    });
    assert.equal(await app.generateTweetPost('你好！', 'French', config), 'Bonjour !');
    assert.equal(calls.length, 1);
    const request = calls[0];
    assert.equal(request.url, `${config.baseUrl}${provider === 'ollama' ? '/api/chat' : '/chat/completions'}`);
    assert.equal(request.body.model, config.model);
    assert.match(request.body.messages[1].content, /目标语言：French/);
    assert.match(request.body.messages[1].content, /你好！/);
    if (provider !== 'ollama') assert.equal(request.options.headers.Authorization, 'Bearer selected-key');
    if (provider === 'antLing') assert.equal(request.body.thinking.type, 'disabled');
  }
});

test('百灵批量翻译使用官方地址、认证和响应内容', async () => {
  const calls = [];
  const app = background(async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["你好"]' } }] }) };
  });
  assert.deepEqual(Array.from(await app.translateBatch(['Hello'], settings)), ['你好']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.ant-ling.com/v1/chat/completions');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer test-key');
  assert.equal(calls[0].body.model, 'Ling-3.0-flash');
  assert.equal(calls[0].body.thinking.type, 'disabled');
});

test('百灵流式翻译正确分发文本和完成事件', async () => {
  const events = [];
  const encoder = new TextEncoder();
  let request;
  const app = background(async (url, options) => {
    request = { url, body: JSON.parse(options.body) };
    return { ok: true, body: new ReadableStream({ start(controller) {
      const data = 'data: {"choices":[{"delta":{"content":"你好"}}]}\n\ndata: [DONE]\n\n';
      const bytes = encoder.encode(data);
      controller.enqueue(bytes.slice(0, 17));
      controller.enqueue(bytes.slice(17));
      controller.close();
    } }) };
  });
  await app.streamTranslationToPort('Hello', settings, { postMessage: (event) => events.push(event) }, new AbortController());
  assert.equal(request.body.stream, true);
  assert.equal(request.url, 'https://api.ant-ling.com/v1/chat/completions');
  assert.equal(events.filter((event) => event.type === 'chunk').map((event) => event.chunk).join(''), '你好');
  assert.equal(events.at(-1).type, 'done');
  assert.equal(events.at(-1).text, '你好');
});

test('总结和 Ask 使用百灵自定义模型与地址', async () => {
  const app = background(async (url, options) => {
    assert.equal(url, 'https://example.com/v1/chat/completions');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'Ling-3.1-flash');
    assert.equal(body.thinking.type, 'disabled');
    return { ok: true, json: async () => ({ choices: [{ message: { content: '摘要' } }] }) };
  });
  assert.equal(await app.chatWithConfiguredProvider({ ...settings, baseUrl: 'https://example.com/v1/', model: 'Ling-3.1-flash' }, [{ role: 'user', content: '总结' }]), '摘要');
});

test('未填写百灵密钥时提示设置且不发送请求', async () => {
  const app = background(() => { throw new Error('不应发送请求'); });
  await assert.rejects(app.translateBatch(['Hello'], { provider: 'antLing' }), /百灵 API Key/);
});

test('旧 Groq 默认模型迁移到 GPT-OSS 20B，保留密钥并使用 Groq 参数', async () => {
  const config = {
    provider: 'openaiCompatible',
    baseUrl: 'https://api.groq.com/openai/v1',
    model: 'llama-3.1-8b-instant',
    apiKey: 'groq-key'
  };
  const app = background(async (url, options) => {
    assert.equal(url, 'https://api.groq.com/openai/v1/chat/completions');
    assert.equal(options.headers.Authorization, 'Bearer groq-key');
    const body = JSON.parse(options.body);
    assert.equal(body.model, 'openai/gpt-oss-20b');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.include_reasoning, false);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["你好"]' } }] }) };
  });
  assert.equal((await app.translateBatch(['Hello'], config))[0], '你好');
  await assert.rejects(app.translateBatch(['Hello'], { ...config, apiKey: '' }), /填写 Groq API Key/);
  assert.equal(app.resolveProviderSettings({ ...config, baseUrl: 'https://example.com' }).model, config.model);
});

test('OpenAI 兼容后端保持原请求格式和本地回退', async () => {
  const calls = [];
  const app = background(async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url, body });
    if (url.startsWith('https://limited.example')) return { ok: false, status: 429, text: async () => 'rate limit' };
    if (url.includes('/api/chat')) return { ok: true, json: async () => ({ message: { content: '["本地翻译"]' } }) };
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["在线翻译"]' } }] }) };
  });
  const online = await app.translateBatch(['Hello'], { provider: 'openaiCompatible', baseUrl: 'https://example.com/v1', model: 'custom' });
  assert.equal(online[0], '在线翻译');
  assert.equal('thinking' in calls[0].body, false);
  const fallback = await app.translateBatch(['Hello'], { provider: 'openaiCompatible', baseUrl: 'https://limited.example/v1', model: 'custom' });
  assert.equal(fallback[0], '本地翻译');
  assert.equal(calls.at(-1).url, 'http://localhost:11434/api/chat');
});

test('百灵翻译 404 在流式和批量路径中都显示百灵错误', async () => {
  const urls = [];
  const app = background(async (url) => {
    urls.push(url);
    return { ok: false, status: 404, text: async () => '{"error":{"message":"No route"}}' };
  });
  const expected = /蚂蚁百灵 API 请求失败（HTTP 404）：No route/;
  await assert.rejects(app.translateBatch(['Hello'], settings), expected);
  await assert.rejects(app.streamTranslationToPort('Hello', settings, {}, new AbortController()), expected);
  assert.deepEqual(urls, Array(2).fill('https://api.ant-ling.com/v1/chat/completions'));
});

test('拒绝使用 Ollama 协议请求百灵地址', async () => {
  const app = background(() => { throw new Error('不应发送请求'); });
  const mismatched = { provider: 'ollama', baseUrl: 'https://api.ant-ling.com/v1' };
  await assert.rejects(app.streamTranslationToPort('Hello', mismatched, {}, new AbortController()), /API 地址属于百灵/);
  await assert.rejects(app.listOllamaModels(mismatched.baseUrl), /API 地址属于百灵/);
  await assert.rejects(app.prewarmOllama(mismatched), /API 地址属于百灵/);
});

test('百灵翻译与总结共用发起间隔，取消排队的翻译不发请求', async () => {
  const starts = [];
  const app = background(async () => {
    starts.push(performance.now());
    return { ok: true, json: async () => ({ choices: [{ message: { content: '["你好"]' } }] }) };
  });
  const controller = new AbortController();
  const results = Promise.allSettled([
    app.translateBatch(['Hello'], settings),
    app.streamTranslationToPort('Cancel', settings, {}, controller),
    app.chatWithConfiguredProvider(settings, [{ role: 'user', content: '总结' }])
  ]);
  await new Promise(setImmediate);
  controller.abort();
  const [batch, stream, summary] = await results;
  assert.equal(batch.status, 'fulfilled');
  assert.equal(stream.reason.name, 'AbortError');
  assert.equal(summary.status, 'fulfilled');
  assert.equal(starts.length, 2);
  assert.ok(starts[1] - starts[0] >= 599);
});

test('百灵 429 按 Retry-After 重试，且限制重试次数', async () => {
  const starts = [];
  const app = background(async () => {
    starts.push(performance.now());
    return {
      ok: false,
      status: 429,
      headers: new Headers({ 'Retry-After': '2' }),
      text: async () => 'rate limit'
    };
  });
  await assert.rejects(app.translateBatch(['Hello'], settings), /HTTP 429/);
  assert.equal(starts.length, 3);
  assert.ok(starts[1] - starts[0] >= 1999);
  assert.ok(starts[2] - starts[1] >= 1999);
});

function popup() {
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', checked: false, style: {}, listeners: {},
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
    });
    return elements.get(selector);
  };
  const app = vm.createContext({ document: { querySelector: element, querySelectorAll: () => [] }, chrome: {}, console });
  vm.runInContext(source('src/popup.js').replace('\ninit();', ''), app);
  vm.runInContext(`
    updateProviderFields = async () => {};
    saveUiState = async () => {};
    loadSettings = async () => ({ ...DEFAULT_SETTINGS, provider: 'openaiCompatible', baseUrl: 'https://old.example/v1', model: 'old-model', apiKey: 'old-key' });
    bindTabs = () => {};
    getUiStateKey = async () => 'test';
    restoreUiState = async () => {};
    chrome.storage = { onChanged: { addListener() {} }, sync: { set: async (settings) => { globalThis.saved = settings; } } };
  `, app);
  return { app, element };
}

test('切换到百灵后，旧的 Ollama 模型查询不会覆盖新配置', async () => {
  const { app, element } = popup();
  app.document.createElement = () => ({});
  element('#ollamaModel').replaceChildren = () => {};
  let finishLookup;
  app.chrome.runtime = {
    sendMessage: () => new Promise((resolve) => { finishLookup = resolve; })
  };
  element('#provider').value = 'ollama';
  element('#baseUrl').value = 'http://localhost:11434';
  const pending = app.loadOllamaModels();

  element('#provider').value = 'antLing';
  element('#baseUrl').value = 'https://api.ant-ling.com/v1';
  element('#model').value = 'Ling-3.0-flash';
  finishLookup({ ok: true, models: ['qwen3.5:4b'] });
  await pending;
  assert.equal(element('#model').value, 'Ling-3.0-flash');
});

test('弹窗切换百灵后预填默认配置，并保存、恢复各后端密钥', async () => {
  const { app, element } = popup();
  await app.init();
  const provider = element('#provider');
  const change = async (value) => {
    provider.value = value;
    for (const listener of provider.listeners.change) await listener();
  };
  await change('antLing');
  assert.equal(element('#baseUrl').value, 'https://api.ant-ling.com/v1');
  assert.equal(element('#model').value, 'Ling-3.0-flash');
  assert.equal(element('#apiKey').value, '');
  element('#apiKey').value = 'ling-key';
  await app.persistSettings();
  await change('openaiCompatible');
  assert.equal(element('#apiKey').value, 'old-key');
  assert.equal(element('#model').value, 'old-model');
  await change('antLing');
  assert.equal(element('#apiKey').value, 'ling-key');
  assert.equal(app.saved.providerConfigs.openaiCompatible.apiKey, 'old-key');
  const saved = app.saved;
  app.applySettings(saved);
  assert.equal(element('#apiKey').value, 'ling-key');
});

test('网页阅读面板切换后端时保留独立配置并同步保存', async () => {
  const code = source('src/content.js');
  const elements = new Map();
  const element = (selector) => {
    if (!elements.has(selector)) elements.set(selector, {
      value: '', checked: false, hidden: false, listeners: {}, label: {},
      matches(selectors) { return selectors.split(',').some((item) => item.trim() === selector); },
      addEventListener(type, fn) { this.listeners[type] = fn; },
      closest() { return this.label; }
    });
    return elements.get(selector);
  };
  const initial = { provider: 'openaiCompatible', baseUrl: 'https://old.example/v1', model: 'old-model', apiKey: 'old-key' };
  const panel = { __pitSettings: initial, querySelector: element, querySelectorAll: (selectors) => selectors.split(',').map((item) => element(item.trim())) };
  const app = vm.createContext({
    panel, DEFAULT_OLLAMA: { baseUrl: 'http://localhost:11434', model: 'qwen3.5:4b' },
    normalizeColor: (value) => value, normalizeFontSizePercent: () => 100,
    normalizeLineHeight: () => 1.4, normalizePanelLocalQaUrl: (value) => value,
    getMarkHighlightColor: () => '#fff2a8', updateTypographyLabels() {},
    applyTranslationTypographyToPage() {}, applyMarkColorToPage() {},
    replaceSelectOptions: (select, options) => { select.value = options[0].value; },
    chrome: { storage: { sync: { set: async (settings) => { app.saved = settings; } } } }
  });
  vm.runInContext(code.slice(code.indexOf('function getPanelProviderDefaults('), code.indexOf('function replaceSelectOptions(')), app);
  vm.runInContext(code.slice(code.indexOf('function persistPanelSettings('), code.indexOf('function applyPanelResize(')), app);
  const start = code.indexOf('  panel.querySelectorAll([\n    ".pit-panel-mode"');
  const end = code.indexOf('\n  panel.querySelector(".pit-panel-translate")', start);
  element('.pit-panel-provider').value = initial.provider;
  element('.pit-panel-model-input').value = initial.model;
  element('.pit-panel-base-url').value = initial.baseUrl;
  element('.pit-panel-api-key').value = initial.apiKey;
  vm.runInContext(code.slice(start, end), app);
  const provider = element('.pit-panel-provider');
  provider.value = 'antLing';
  provider.listeners.input();
  provider.listeners.change();
  assert.equal(element('.pit-panel-base-url').value, 'https://api.ant-ling.com/v1');
  assert.equal(element('.pit-panel-model-input').value, 'Ling-3.0-flash');
  assert.equal(element('.pit-panel-api-key').value, '');
  assert.equal(element('.pit-panel-model-select').hidden, true);
  assert.equal(element('.pit-panel-api-key').label.hidden, false);
  element('.pit-panel-api-key').value = 'ling-key';
  element('.pit-panel-api-key').listeners.input();
  provider.value = 'openaiCompatible';
  provider.listeners.change();
  assert.equal(element('.pit-panel-model-input').value, 'old-model');
  assert.equal(element('.pit-panel-api-key').value, 'old-key');
  provider.value = 'antLing';
  provider.listeners.change();
  assert.equal(element('.pit-panel-api-key').value, 'ling-key');
  assert.equal(app.saved.provider, 'antLing');
  assert.equal(app.saved.providerConfigs.antLing.apiKey, 'ling-key');
});

test('X 短帖可用于翻译后的总结和问答，空帖和普通网页保留内容检查', async () => {
  const app = background(async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.messages[1].content, /Short post/);
    const content = body.format === 'json' ? '{"answer":"简短回复","needsSearch":false}' : '简短总结';
    return { ok: true, json: async () => ({ message: { content } }) };
  });
  const page = { sourceType: 'x', blocks: [{ role: 'author', original: 'Short post' }] };
  assert.equal(await app.buildArticleOverview(page), '简短总结');
  assert.match((await app.askArticle(page, '说了什么？')).answer, /简短回复/);
  await assert.rejects(app.buildArticleOverview({ sourceType: 'x', blocks: [] }), /尚未读取/);
  await assert.rejects(app.buildArticleOverview({ ...page, sourceType: 'web' }), /内容太少/);
});
