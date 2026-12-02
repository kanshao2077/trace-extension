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
    this.value = '';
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
  focus() { this.ownerDocument.activeElement = this; }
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
const defaultStats = { completedCount: 0, activeCount: 0, attentionCount: 0, durationSeconds: 0, retainedLimit: 20 };

async function createPopup({ handlers = {}, initialDraft = '', clipboardText = '' } = {}) {
  const document = {
    elements: new Map(),
    downloads: [],
    activeElement: null,
    querySelector(selector) { return this.elements.get(selector.slice(1)); },
    createElement(tagName) { return new FakeElement(tagName, this); },
  };
  document.body = new FakeElement('body', document);
  ['cost', 'completed', 'duration', 'retained', 'task-note', 'action-note', 'recent-section', 'recent-list', 'recent-count', 'settings', 'link-form', 'share-input', 'paste-share', 'link-submit', 'link-note', 'recover-task', 'configure-key', 'pending-jobs', 'open-video', 'audio-import']
    .forEach(id => document.elements.set(id, new FakeElement(id === 'recent-list' ? 'ol' : 'div', document)));
  document.elements.get('recent-section').hidden = true;
  document.elements.get('task-note').hidden = true;
  document.elements.get('action-note').hidden = true;
  document.elements.get('link-note').hidden = true;

  const messages = [];
  const sessionData = {};
  if (initialDraft) sessionData.xhsTranscriptShareDraftV1 = initialDraft;
  let clipboard = clipboardText;
  let optionsOpened = false;
  const context = vm.createContext({
    document,
    console,
    Blob,
    URL,
    navigator: { clipboard: {
      async writeText(value) { clipboard = value; },
      async readText() { return clipboard; },
    } },
    setTimeout(callback) { callback(); return 1; },
    chrome: {
      storage: { session: {
        async get(key) { return { [key]: sessionData[key] }; },
        async set(values) { Object.assign(sessionData, values); },
        async remove(key) { delete sessionData[key]; },
      } },
      runtime: {
        async sendMessage(message) {
          messages.push(message);
          if (handlers[message.type]) return handlers[message.type](message);
          if (message.type === 'XHS_GET_STATS') return { ok: true, stats: { ...defaultStats } };
          if (message.type === 'XHS_GET_RECENT') return { ok: true, recent: [] };
          throw new Error('UNEXPECTED_MESSAGE');
        },
        openOptionsPage() { optionsOpened = true; },
      },
    },
  });
  const source = readFileSync(path.join(__dirname, '../extension/popup.js'), 'utf8');
  vm.runInContext(source, context, { filename: 'popup.js' });
  await flush();
  await flush();
  return {
    document,
    messages,
    sessionData,
    optionsOpened: () => optionsOpened,
    clipboard: () => clipboard,
    setClipboard(value) { clipboard = value; },
  };
}

test('最近逐字稿可展开、真实复制和导出，且不会发起识别', async () => {
  const markdown = '# 口播测试\n\n逐字稿';
  const popup = await createPopup({ handlers: {
    XHS_GET_STATS: () => ({ ok: true, stats: {
      completedCount: 1, activeCount: 0, attentionCount: 0, durationSeconds: 82.617, retainedLimit: 20,
    } }),
    XHS_GET_RECENT: () => ({ ok: true, recent: [{
      noteId: 'a', title: '口播/测试', author: '作者', durationSeconds: 82.617, savedAt: 1793522322332, markdown,
    }] }),
  } });
  const { document } = popup;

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
  assert.equal(popup.clipboard(), markdown);
  assert.match(document.elements.get('action-note').textContent, /已复制/);
  await exportButton.click();
  assert.equal(document.downloads.length, 1);
  assert.equal(document.downloads[0].filename, '口播-测试.md');
  assert.ok(document.downloads[0].href.startsWith('blob:'));
  await document.elements.get('settings').click();
  assert.equal(popup.optionsOpened(), true);
  assert.deepEqual(popup.messages.map(message => message.type).sort(), ['XHS_GET_RECENT', 'XHS_GET_STATS']);
});

test('粘贴整段分享文案后交给后台，并自动复制返回的原文', async () => {
  const markdown = '# 测试节目\n\n- 来源：小宇宙\n\n## 口播逐字稿\n\n[00:00] 原文。';
  const popup = await createPopup({ handlers: {
    XHS_START_FROM_URL: () => ({ ok: true, task: {
      noteId: 'xiaoyuzhou:' + 'a'.repeat(24), status: 'completed', result: { markdown },
    } }),
  } });
  const { document } = popup;
  const input = document.elements.get('share-input');
  const shareText = '分享一期节目 https://www.xiaoyuzhoufm.com/episode/' + 'a'.repeat(24) + ' 复制打开';
  input.value = shareText;
  await input.listeners.input();
  await document.elements.get('link-form').listeners.submit({ preventDefault() {} });
  await flush();
  await flush();
  await flush();

  const start = popup.messages.find(message => message.type === 'XHS_START_FROM_URL');
  assert.equal(start.url, shareText);
  assert.equal(popup.clipboard(), markdown);
  assert.equal(input.value, '');
  assert.equal(popup.sessionData.xhsTranscriptShareDraftV1, undefined);
  assert.equal(document.elements.get('link-submit').disabled, false);
  assert.match(document.elements.get('link-note').textContent, /已提取并自动复制原文/);
  assert.ok(!popup.messages.some(message => message.type === 'XHS_START'));
});

test('显式粘贴会读取完整文案并保留草稿，不会自动提交', async () => {
  const shareText = '完整分享 https://www.xiaohongshu.com/discovery/item/6b0b915e000000002a00ce1c?source=webshare';
  const popup = await createPopup({ initialDraft: '上次未完成的草稿', clipboardText: shareText });
  const { document } = popup;
  const input = document.elements.get('share-input');
  assert.equal(input.value, '上次未完成的草稿');

  await document.elements.get('paste-share').click();
  assert.equal(input.value, shareText);
  assert.equal(popup.sessionData.xhsTranscriptShareDraftV1, shareText);
  assert.match(document.elements.get('link-note').textContent, /已识别小红书链接/);
  assert.match(document.elements.get('link-note').textContent, /点击“提取口播”开始/);
  assert.ok(!popup.messages.some(message => message.type === 'XHS_START_FROM_URL'));
});

test('只有参数尾部时在本地拦截，不发送后台请求', async () => {
  const popup = await createPopup();
  const { document } = popup;
  const input = document.elements.get('share-input');
  input.value = 'source=webshare&xhsshare=pc_web&xsec_token=abc';
  await document.elements.get('link-form').listeners.submit({ preventDefault() {} });

  assert.match(document.elements.get('link-note').textContent, /链接不完整/);
  assert.equal(document.elements.get('link-submit').disabled, false);
  assert.equal(input.value, 'source=webshare&xhsshare=pc_web&xsec_token=abc');
  assert.ok(!popup.messages.some(message => message.type === 'XHS_START_FROM_URL'));
});

test('最近记录读取失败不会拖垮统计、粘贴和输入区', async () => {
  const popup = await createPopup({ handlers: {
    XHS_GET_STATS: () => ({ ok: true, stats: {
      completedCount: 1, activeCount: 0, attentionCount: 0, durationSeconds: 52.687, retainedLimit: 20,
    } }),
    XHS_GET_RECENT: () => ({ ok: false, error: 'UNKNOWN_MESSAGE' }),
  } });
  const { document } = popup;

  assert.equal(document.elements.get('cost').textContent, '¥0.0042');
  assert.equal(document.elements.get('completed').textContent, '1 条');
  assert.equal(document.elements.get('recent-section').hidden, true);
  assert.match(document.elements.get('task-note').textContent, /UNKNOWN_MESSAGE/);
  assert.match(document.elements.get('task-note').textContent, /粘贴和提取仍可使用/);
  assert.equal(document.elements.get('link-submit').disabled, false);
  assert.equal(document.elements.get('paste-share').disabled, false);
});

test('解除待确认保护需要显式点击，解除本身不再次提交', async () => {
  const popup = await createPopup({ handlers: {
    XHS_START_FROM_URL: () => ({ ok: true, task: { noteId: 'fixture', createdAt: 42, status: 'submission_unknown' } }),
    XHS_RESET_TASK: message => ({ ok: message.createdAt === 42 && message.noteId === 'fixture' }),
  } });
  const element = id => popup.document.elements.get(id);
  element('share-input').value = 'https://www.xiaohongshu.com/explore/fixture';
  await element('link-form').listeners.submit({ preventDefault() {} });
  await flush();
  assert.equal(element('recover-task').hidden, false);
  await element('recover-task').click();
  assert.equal(element('recover-task').hidden, true);
  assert.match(element('link-note').textContent, /已解除保护/);
  assert.equal(popup.messages.filter(m => m.type === 'XHS_START_FROM_URL').length, 1);
});

test('抖音转义分享链接进入解析，跳转失败时提示详情页替代入口', async () => {
  const popup = await createPopup({ handlers: {
    XHS_START_FROM_URL: () => ({ ok: false, error: 'LINK_RESOLVE_NETWORK' }),
  } });
  const element = id => popup.document.elements.get(id);
  element('share-input').value = String.raw`网感剪辑 https\://v.douyin.com/uumqzQQvXM0/ 复制此链接`;
  await element('link-form').listeners.submit({ preventDefault() {} });
  await flush();
  assert.ok(popup.messages.some(message => message.type === 'XHS_START_FROM_URL'));
  assert.match(element('link-note').textContent, /短链未能跳转/);
});
