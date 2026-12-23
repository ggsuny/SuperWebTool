const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { test } = require('node:test');
const { JSDOM } = require('jsdom');

const script = readFileSync(require.resolve('../src/content.js'), 'utf8');

function openPage(t, html, url = 'https://x.com/example/status/1') {
  const { window } = new JSDOM('<style>* { opacity: 1 }</style>' + html, {
    url, runScripts: 'outside-only', pretendToBeVisual: true
  });
  t.after(() => window.close());
  // jsdom doesn't lay out boxes. Keep display/visibility filtering in the content script.
  const proto = window.HTMLElement.prototype;
  Object.defineProperty(proto, 'innerText', { get() { return this.textContent; } });
  Object.defineProperty(proto, 'offsetWidth', { get() { return this.closest('[hidden]') ? 0 : 400; } });
  proto.getBoundingClientRect = () => ({ width: 400, height: 40, top: 0, bottom: 40 });
  window.Range.prototype.getBoundingClientRect = () => ({ width: 0, height: 0 });
  let receive;
  const requests = [];
  window.chrome = { runtime: {
    onMessage: { addListener(fn) { receive = fn; } },
    connect() {
      let respond;
      return {
        onMessage: { addListener(fn) { respond = fn; } },
        onDisconnect: { addListener() {} }, disconnect() {},
        postMessage({ text }) {
          requests.push(text);
          respond({ type: 'done', text: '测试译文' });
        }
      };
    }
  } };
  window.eval(script);
  const send = (type, settings = {}) => new Promise((resolve, reject) => {
    receive({ type, settings }, {}, (result) => result.ok ? resolve(result) : reject(Error(result.error)));
  });
  return {
    document: window.document, window, requests, send,
    originals: async () => Array.from((await send('GET_PAGE_BUNDLE')).blocks, b => b.original),
    async translate(mode = 'append') {
      const result = await send('TRANSLATE_PAGE', { mode, provider: 'test' });
      await new Promise(resolve => setImmediate(resolve));
      return result;
    }
  };
}

test('X 时间线仅按正文翻译，跳过列表项、作者、展开按钮和隐藏副本', async t => {
  const app = openPage(t, `<main><h1 class="sr-only">Duplicate post heading</h1>
    <ul><li><div role="article"><article role="none">
      <a href="/user"><div dir="auto">Author name</div></a>
      <div lang="en" dir="auto"><span>One brief post</span><button lang="en">Show more</button></div>
      <div role="group">Reply and share</div></article></div></li></ul>
    <article><div lang="en" hidden>Hidden duplicate</div></article>
    <aside>Trending topics</aside></main>`);
  assert.deepEqual(await app.originals(), ['One brief post']);
  assert.equal((await app.translate()).translated, 1);
  assert.deepEqual(app.requests, ['One brief post']);
  assert.equal(app.document.querySelector('article div[lang] > .pit-translation').textContent, '测试译文');
  assert.deepEqual(await app.originals(), ['One brief post']);
});

test('旧版短帖、引用和拆开的文字分别处理，替换模式可完整还原', async t => {
  const app = openPage(t, `<main><article data-testid="tweet">
    <div data-testid="tweetText"><span lang="en">Hi</span><span>!</span></div>
    <div role="link"><div data-testid="tweetText" lang="en">Great idea</div></div>
    <div data-testid="User-Name" lang="en">Ignored name</div></article></main>`, 'https://mobile.twitter.com/home');
  const before = app.document.querySelector('main').innerHTML;
  assert.equal((await app.translate('replace')).translated, 2);
  assert.deepEqual(app.requests, ['Hi!', 'Great idea']);
  assert.deepEqual(await app.originals(), ['Hi!', 'Great idea']);
  await app.send('RESTORE_PAGE');
  assert.equal(app.document.querySelector('main').innerHTML, before);
});

test('X 忽略链接与符号占比，保留夹杂链接的正文，跳过纯链接、标签和简体中文', async t => {
  const app = openPage(t, `<article>
    <div lang="en">https://example.org/news Read this!</div>
    <div lang="en">🚀🚀🚀 +23.51% +43.51% Go!</div>
    <div lang="en"><a href="https://t.co/abc">example.org/…</a></div>
    <div lang="en">@someone #Topic $AAPL</div>
    <div lang="zh">这是一个简体中文帖子</div>
    <div lang="en">🚀🚀 42%</div>
  </article>`);
  assert.equal((await app.translate()).translated, 2);
  assert.deepEqual(app.requests, ['PITLINK0 Read this!', '🚀🚀🚀 +23.51% +43.51% Go!']);
  assert.ok((await app.originals()).includes('这是一个简体中文帖子'));
});

test('X 等待异步正文，滚动替换帖子后重新读取当前内容', async t => {
  const app = openPage(t, '<main><div role="progressbar"></div></main>');
  const main = app.document.querySelector('main');
  const pending = app.translate();
  setTimeout(() => { main.innerHTML = '<article><div lang="en">Loaded later</div></article>'; }, 30);
  assert.equal((await pending).translated, 1);
  assert.deepEqual(app.requests, ['Loaded later']);
  main.innerHTML = '<div role="article"><div dir="auto" lang="fr">Bonjour</div></div>';
  assert.deepEqual(await app.originals(), ['Bonjour']);
});

test('X 在等待期间恢复原文会取消本次翻译', async t => {
  const app = openPage(t, '<main></main>');
  const pending = app.translate();
  await new Promise(resolve => setImmediate(resolve));
  await app.send('RESTORE_PAGE');
  app.document.querySelector('main').innerHTML = '<article><div lang="en">Never translate this</div></article>';
  assert.equal((await pending).cancelled, true);
  assert.deepEqual(app.requests, []);
});

test('普通网页继续按段落翻译', async t => {
  const app = openPage(t, '<main><p>Ordinary article paragraph.</p></main>', 'https://example.org/');
  assert.equal((await app.translate()).translated, 1);
  assert.deepEqual(app.requests, ['Ordinary article paragraph.']);
});

test('X 获取页内容也会等待正文，展开长帖后不复用截断时的译文', async t => {
  const app = openPage(t, '<main></main>');
  const text = 'Testing the expanded version. '.repeat(18);
  const pending = app.originals();
  const main = app.document.querySelector('main');
  main.innerHTML = `<article><div lang="en">${text}<button>Show more</button></div></article>`;
  assert.deepEqual(await pending, [text.trim()]);
  await app.translate();
  await app.translate();
  assert.equal(app.requests.length, 1);
  main.querySelector('div').textContent = text + 'More details.';
  await app.translate();
  assert.equal(app.requests.length, 2);
  assert.match(app.requests.at(-1), /More details\.$/);
});

test('X 切换详情页时不把上一个页面的翻译任务带到新页面', async t => {
  const app = openPage(t, '<main></main>');
  const pending = app.translate();
  await new Promise(resolve => setImmediate(resolve));
  app.window.history.pushState({}, '', '/example/status/2');
  app.document.querySelector('main').innerHTML = '<article><div lang="en">Different post</div></article>';
  assert.equal((await pending).cancelled, true);
  assert.deepEqual(app.requests, []);
  assert.deepEqual(await app.originals(), ['Different post']);
});

test('X 仅有简体中文或纯链接时区分无需翻译和未读取到正文', async t => {
  const app = openPage(t, `<main><article>
    <div lang="zh">今天阳光很好</div><div lang="zxx">https://example.com</div>
    <div lang="en" style="visibility:hidden">Hidden content</div>
    <div lang="en" contenteditable="true">Draft text</div>
  </article></main>`);
  const result = await app.translate();
  assert.equal(result.translated, 0);
  assert.match(result.message, /没有需要翻译/);
  assert.deepEqual(app.requests, []);
});

test('X 长文、嵌套语言节点和非拉丁字母回复不会遗漏或重复', async t => {
  const app = openPage(t, `<main>
    <div data-testid="twitterArticleReadView">
      <div data-testid="twitter-article-title">Long article title</div>
      <div data-block="true"><div class="public-DraftStyleDefault-block"><span lang="en">Opening paragraph</span></div></div>
    </div>
    <div role="article"><div lang="ru">Доброе утро</div></div>
    <article><div data-testid="tweetText"><span lang="en"><span lang="en">Thanks</span></span><img alt="👍"></div></article>
  </main>`);
  assert.equal((await app.translate()).translated, 4);
  assert.deepEqual(app.requests, ['Long article title', 'Opening paragraph', 'Доброе утро', 'Thanks👍']);
});

test('X 中文主帖先加载时仍能翻译后到的回复，并保留原帖顺序', async t => {
  const app = openPage(t, '<main><article><div lang="zh">今天天气真好</div></article></main>');
  const pending = app.translate();
  setTimeout(() => app.document.querySelector('main').insertAdjacentHTML('beforeend',
    '<article><div dir="auto"><span lang="en">Yes</span>, <span lang="en">it is!</span></div></article>'), 30);
  assert.equal((await pending).translated, 1);
  assert.deepEqual(app.requests, ['Yes, it is!']);
  const { blocks } = await app.send('GET_PAGE_BUNDLE');
  assert.equal(blocks[0].role, 'author');
  assert.equal(blocks[0].original, '今天天气真好');
  assert.equal(blocks[1].role, 'commenter');
  assert.equal(blocks[1].translation, '测试译文');
});

test('X 只有加载占位和页面控件时会超时，不翻译界面文字', async t => {
  const app = openPage(t, '<main><h1>Recent posts</h1><div role="progressbar">Loading</div></main>');
  let now = 0;
  app.window.Date.now = () => (now += 1000);
  const result = await app.translate();
  assert.equal(result.translated, 0);
  assert.match(result.message, /尚未读取到 X 帖子正文/);
  assert.deepEqual(app.requests, []);
});
