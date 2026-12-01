const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeElement {
  constructor(tagName, document) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = document;
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
    this.attributes = {};
    this.style = { cssText: '' };
    this.className = '';
    this.textContent = '';
    this.value = '';
    this.hidden = false;
    this.classList = {
      toggle: (name, force) => {
        const classes = new Set(this.className.split(/\s+/).filter(Boolean));
        if (force) classes.add(name); else classes.delete(name);
        this.className = [...classes].join(' ');
      },
    };
  }
  append(...nodes) { nodes.forEach(node => this.appendChild(node)); }
  appendChild(node) { this.children.push(node); node.parentElement = this; return node; }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(name, value) { this.attributes[name] = value; }
  select() {}
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
  }
  async click() {
    if (this.tagName === 'A') this.ownerDocument.downloads.push({ href: this.href, filename: this.download });
    if (this.listeners.click) return await this.listeners.click();
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

async function createOptions({ recentError = '' } = {}) {
  const document = {
    elements: new Map(),
    downloads: [],
    querySelector(selector) { return this.elements.get(selector.slice(1)); },
    createElement(tagName) { return new FakeElement(tagName, this); },
  };
  document.body = new FakeElement('body', document);
  ['api-key', 'base-url', 'status', 'data-status', 'data-summary', 'transcript-list', 'save', 'clear']
    .forEach(id => document.elements.set(id, new FakeElement('div', document)));
  document.elements.get('data-status').hidden = true;

  const localData = { xhsTranscriptConfigV1: { apiKey: 'sk-local-test', baseUrl: 'https://example.com/api/v1' } };
  const messages = [];
  let clipboard = '';
  const markdown = '# 播客节目标题\n\n- 来源：小宇宙\n\n## 口播逐字稿\n\n[00:00] 完整原文。';
  const context = vm.createContext({
    document,
    console,
    Blob,
    URL,
    navigator: { clipboard: { async writeText(value) { clipboard = value; } } },
    setTimeout(callback) { callback(); return 1; },
    window: { confirm: () => true },
    XhsDashScope: { checkLocalApiKey: apiKey => ({ configured: /^sk-/.test(apiKey) }) },
    chrome: {
      storage: { local: {
        async get(key) { return { [key]: localData[key] }; },
        async set(values) { Object.assign(localData, values); },
      } },
      runtime: { async sendMessage(message) {
        messages.push(message);
        if (message.type === 'XHS_GET_STATS') return { ok: true, stats: { completedCount: 1, durationSeconds: 52.687, retainedLimit: 20 } };
        if (message.type === 'XHS_GET_RECENT') {
          if (recentError) return { ok: false, error: recentError };
          return { ok: true, recent: [{ noteId: 'xiaoyuzhou:a', title: '播客节目标题', source: '小宇宙', durationSeconds: 52.687, markdown }] };
        }
        if (message.type === 'XHS_CONFIG_UPDATED') return { ok: true };
        if (message.type === 'XHS_CLEAR_COMPLETED') return { ok: true };
        throw new Error('UNEXPECTED_MESSAGE');
      } },
    },
  });
  const source = readFileSync(path.join(__dirname, '../extension/options.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'options.js' });
  await flush();
  await flush();
  return { document, messages, localData, markdown, clipboard: () => clipboard };
}

test('设置页说明覆盖三个平台并提供完整本地文稿入口', () => {
  const html = readFileSync(path.join(__dirname, '../extension/options.html'), 'utf8');
  assert.match(html, /小红书、抖音、小宇宙/);
  assert.match(html, /我的文稿/);
  assert.match(html, /transcript-list/);
  assert.doesNotMatch(html, /仅支持小红书/);
});

test('本地文稿可查看全文、复制、导出，保存文案不使用技术黑话', async () => {
  const options = await createOptions();
  const { document } = options;
  assert.equal(document.elements.get('data-summary').textContent, '1 条 · 53 秒 · 估算 ¥0.0042');
  const item = document.elements.get('transcript-list').children[0];
  const disclosure = item.children[0];
  const detail = item.children[1];
  await disclosure.click();
  assert.equal(detail.hidden, false);
  assert.equal(detail.children[0].textContent, options.markdown);
  const [copyButton, exportButton] = detail.children[1].children;
  await copyButton.click();
  assert.equal(options.clipboard(), options.markdown);
  await exportButton.click();
  assert.equal(document.downloads[0].filename, '播客节目标题.md');

  document.elements.get('api-key').value = 'sk-new-test';
  document.elements.get('base-url').value = 'https://example.com/api/v1/';
  await document.elements.get('save').click();
  assert.equal(options.localData.xhsTranscriptConfigV1.baseUrl, 'https://example.com/api/v1');
  assert.match(document.elements.get('status').textContent, /首次提取时会自动检查/);
  assert.doesNotMatch(document.elements.get('status').textContent, /未进行联网验证/);
});

test('文稿读取失败时显示具体原因，不清空配置区', async () => {
  const options = await createOptions({ recentError: 'UNKNOWN_MESSAGE' });
  const { document } = options;
  assert.equal(document.elements.get('api-key').value, 'sk-local-test');
  assert.equal(document.elements.get('data-status').hidden, false);
  assert.match(document.elements.get('data-status').textContent, /UNKNOWN_MESSAGE/);
});
