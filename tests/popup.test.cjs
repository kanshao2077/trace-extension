const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class FakeElement {
  constructor(tagName, ownerDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
    this.attributes = {};
    this.style = { cssText: '' };
    this.textContent = '';
    this.className = '';
    this.hidden = false;
    this.disabled = false;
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
  animate() {}
  select() {}
  remove() {
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(node => node !== this);
  }
  async click() {
    if (this.disabled) return;
    if (this.tagName === 'A') this.ownerDocument.downloads.push({ href: this.href, filename: this.download });
    if (this.listeners.click) return await this.listeners.click();
  }
}

const flush = () => new Promise(resolve => setImmediate(resolve));

test('最近逐字稿可展开、真实复制和导出，且不会发起识别', async () => {
  const document = {
    elements: new Map(),
    downloads: [],
    querySelector(selector) { return this.elements.get(selector.slice(1)); },
    createElement(tagName) { return new FakeElement(tagName, this); },
  };
  document.body = new FakeElement('body', document);
  ['cost', 'completed', 'duration', 'retained', 'task-note', 'action-note', 'recent-section', 'recent-list', 'recent-count', 'settings', 'link-form', 'share-input', 'link-submit', 'link-note']
    .forEach(id => document.elements.set(id, new FakeElement(id === 'recent-list' ? 'ol' : 'div', document)));
  document.elements.get('recent-section').hidden = true;
  document.elements.get('task-note').hidden = true;
  document.elements.get('action-note').hidden = true;
  document.elements.get('link-note').hidden = true;

  const markdown = '# 口播测试\n\n逐字稿';
  const messages = [];
  let clipboard = '';
  let optionsOpened = false;
  const context = vm.createContext({
    document,
    console,
    Blob,
    URL,
    navigator: { clipboard: { async writeText(value) { clipboard = value; } } },
    setTimeout(callback) { callback(); return 1; },
    chrome: { runtime: {
      async sendMessage(message) {
        messages.push(message.type);
        if (message.type === 'XHS_GET_STATS') return { ok: true, stats: {
          completedCount: 1, activeCount: 0, attentionCount: 0, durationSeconds: 82.617, retainedLimit: 20,
        } };
        if (message.type === 'XHS_GET_RECENT') return { ok: true, recent: [{
          noteId: 'a', title: '口播/测试', author: '作者', durationSeconds: 82.617, savedAt: 1793522322332, markdown,
        }] };
        throw new Error('UNEXPECTED_MESSAGE');
      },
      openOptionsPage() { optionsOpened = true; },
    } },
  });
  const source = readFileSync(path.join(__dirname, '../extension/popup.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'popup.js' });
  await flush();
  await flush();

  assert.equal(document.elements.get('cost').textContent, '¥0.0066');
  assert.equal(document.elements.get('recent-section').hidden, false);
  const list = document.elements.get('recent-list');
  assert.equal(list.children.length, 1);
  const row = list.children[0];
  const disclosure = row.children[0];
  const detail = row.children[1];
  assert.equal(detail.hidden, true);
  await disclosure.click();
  assert.equal(detail.hidden, false);
  assert.equal(disclosure.attributes['aria-expanded'], 'true');

  const [copyButton, exportButton] = detail.children[1].children;
  await copyButton.click();
  assert.equal(clipboard, markdown);
  assert.match(document.elements.get('action-note').textContent, /已复制/);
  await exportButton.click();
  assert.equal(document.downloads.length, 1);
  assert.equal(document.downloads[0].filename, '口播-测试.md');
  assert.ok(document.downloads[0].href.startsWith('blob:'));
  await document.elements.get('settings').click();
  assert.equal(optionsOpened, true);
  assert.deepEqual(messages.sort(), ['XHS_GET_RECENT', 'XHS_GET_STATS']);
  assert.ok(!messages.includes('XHS_START'));
});

test('粘贴整段分享文案后交给后台，并自动复制返回的原文', async () => {
  const document = {
    elements: new Map(),
    downloads: [],
    querySelector(selector) { return this.elements.get(selector.slice(1)); },
    createElement(tagName) { return new FakeElement(tagName, this); },
  };
  document.body = new FakeElement('body', document);
  ['cost', 'completed', 'duration', 'retained', 'task-note', 'action-note', 'recent-section', 'recent-list', 'recent-count', 'settings', 'link-form', 'share-input', 'link-submit', 'link-note']
    .forEach(id => document.elements.set(id, new FakeElement(id === 'recent-list' ? 'ol' : 'div', document)));
  document.elements.get('recent-section').hidden = true;
  document.elements.get('task-note').hidden = true;
  document.elements.get('action-note').hidden = true;
  document.elements.get('link-note').hidden = true;

  const markdown = '# 测试节目\n\n- 来源：小宇宙\n\n## 口播逐字稿\n\n[00:00] 原文。';
  const messages = [];
  let clipboard = '';
  const context = vm.createContext({
    document,
    console,
    Blob,
    URL,
    navigator: { clipboard: { async writeText(value) { clipboard = value; } } },
    setTimeout(callback) { callback(); return 1; },
    chrome: { runtime: {
      async sendMessage(message) {
        messages.push(message);
        if (message.type === 'XHS_GET_STATS') return { ok: true, stats: {
          completedCount: 0, activeCount: 0, attentionCount: 0, durationSeconds: 0, retainedLimit: 20,
        } };
        if (message.type === 'XHS_GET_RECENT') return { ok: true, recent: [] };
        if (message.type === 'XHS_START_FROM_URL') return {
          ok: true,
          task: {
            noteId: 'xiaoyuzhou:' + 'a'.repeat(24),
            status: 'completed',
            result: { markdown },
          },
        };
        throw new Error('UNEXPECTED_MESSAGE');
      },
      openOptionsPage() {},
    } },
  });
  const source = readFileSync(path.join(__dirname, '../extension/popup.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'popup.js' });
  await flush();
  await flush();

  const input = document.elements.get('share-input');
  const shareText = '分享一期节目 https://www.xiaoyuzhoufm.com/episode/' + 'a'.repeat(24) + ' 复制打开';
  input.value = shareText;
  await document.elements.get('link-form').listeners.submit({ preventDefault() {} });
  await flush();
  await flush();
  await flush();

  const start = messages.find(message => message.type === 'XHS_START_FROM_URL');
  assert.equal(start.url, shareText);
  assert.equal(clipboard, markdown);
  assert.equal(input.value, '');
  assert.equal(document.elements.get('link-submit').disabled, false);
  assert.match(document.elements.get('link-note').textContent, /已提取并自动复制原文/);
  assert.ok(!messages.some(message => message.type === 'XHS_START'));
});
