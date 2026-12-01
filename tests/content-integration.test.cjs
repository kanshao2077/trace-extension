const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../extension');
const read = file => readFileSync(path.join(root, file), 'utf8');
const flush = () => new Promise(resolve => setImmediate(resolve));

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName.toUpperCase();
    this.children = [];
    this.parentElement = null;
    this.listeners = {};
    this.attributes = {};
    this.style = { cssText: '' };
    this.textContent = '';
    this.disabled = false;
    this.visible = true;
  }

  appendChild(child) {
    if (child.parentElement) child.parentElement.removeChild(child);
    this.children.push(child);
    child.parentElement = this;
    if (child.tagName === 'SCRIPT') queueMicrotask(() => child.onload());
    return child;
  }

  removeChild(child) {
    this.children = this.children.filter(item => item !== child);
    child.parentElement = null;
  }

  remove() {
    if (this.parentElement) this.parentElement.removeChild(this);
  }

  addEventListener(type, listener) { this.listeners[type] = listener; }
  setAttribute(name, value) { this.attributes[name] = value; }
  getBoundingClientRect() { return { width: this.visible ? 400 : 0, height: this.visible ? 40 : 0 }; }
  animate() {}
  select() {}

  click() {
    if (this.disabled || !this.listeners.click) return Promise.resolve();
    return Promise.resolve(this.listeners.click());
  }
}

test('页面按钮、SPA 隔离、迟到响应与剪贴板回退均无真实 ASR', async () => {
  const noteA = 'a'.repeat(24);
  const noteB = 'b'.repeat(24);
  const noteC = 'c'.repeat(24);
  const page = id => `https://www.xiaohongshu.com/explore/${id}`;
  const location = { href: page(noteA), origin: 'https://www.xiaohongshu.com' };
  const mount = new FakeElement('div');
  const body = new FakeElement('body');
  const documentElement = new FakeElement('html');
  const document = {
    body,
    documentElement,
    querySelectorAll: selector => selector === '.interact-container' ? [mount] : [],
    createElement: tag => new FakeElement(tag),
    execCommand: command => command === 'copy' && fallbackSucceeds,
  };
  const messageListeners = [];
  const window = {
    addEventListener(type, listener) {
      if (type === 'message') messageListeners.push(listener);
    },
    postMessage(message) {
      if (message.source !== 'xhs-transcript-content') return;
      const noteId = message.noteId;
      const result = {
        media: {
          noteId,
          sourceUrl: page(noteId),
          url: `https://sns-video.xhscdn.com/${noteId}.mp4`,
          durationSeconds: 20,
          contentType: 'video/mp4',
          sizeBytes: 1024,
        },
        metadata: { title: noteId, author: '作者', sourceUrl: page(noteId), durationSeconds: 20 },
      };
      queueMicrotask(() => messageListeners.forEach(listener => listener({
        source: window,
        origin: location.origin,
        data: {
          source: 'xhs-transcript-page', type: 'CURRENT_NOTE_MEDIA', requestId: message.requestId,
          noteId, ok: true, result,
        },
      })));
    },
  };
  const tasks = {};
  const starts = [];
  let deferStart = false;
  let releaseStart;
  let fallbackSucceeds = true;
  let clipboardAttempts = 0;
  let syncPage;
  const chrome = {
    runtime: {
      getURL: file => `chrome-extension://offline/${file}`,
      onMessage: { addListener() {} },
      openOptionsPage() {},
      async sendMessage(message) {
        if (message.type === 'XHS_GET_TASK') return { ok: true, task: tasks[message.noteId] || null };
        if (message.type === 'XHS_RESET_TASK') {
          delete tasks[message.noteId];
          return { ok: true, task: null };
        }
        if (message.type === 'XHS_START') {
          starts.push(message.payload);
          if (deferStart) await new Promise(resolve => { releaseStart = resolve; });
          const noteId = message.payload.noteId;
          const task = {
            noteId, status: 'completed', updatedAt: starts.length,
            result: { markdown: `# ${noteId}\n\n离线逐字稿` },
          };
          tasks[noteId] = task;
          return { ok: true, task };
        }
        throw new Error('UNEXPECTED_MESSAGE');
      },
    },
  };
  const context = vm.createContext({
    window,
    document,
    location,
    chrome,
    navigator: { clipboard: { async writeText() { clipboardAttempts += 1; throw new Error('CLIPBOARD_DENIED'); } } },
    crypto: { randomUUID: () => `request-${starts.length}-${Math.random()}` },
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: callback => { syncPage = callback; return 1; },
  });
  ['src/xhs.js', 'src/sites.js', 'src/view-state.js', 'content.js'].forEach(file => {
    vm.runInContext(read(file), context, { filename: file });
  });
  await flush();

  const button = mount.children.find(child => child.tagName === 'BUTTON');
  assert.ok(button, '入口挂载到可见 interact-container');
  assert.equal(button.textContent, '复制口播');

  await button.click();
  await flush();
  assert.equal(starts.length, 1);
  assert.equal(clipboardAttempts, 1);
  assert.equal(button.textContent, '已复制 ✓', '回退复制真实成功后才显示成功');

  fallbackSucceeds = false;
  await button.click();
  assert.equal(button.textContent, '点击复制', '复制失败不能显示已复制');

  tasks[noteB] = {
    noteId: noteB, status: 'completed', updatedAt: 2,
    result: { markdown: `# ${noteB}\n\n恢复逐字稿` },
  };
  location.href = page(noteB);
  syncPage();
  await flush();
  assert.equal(button.textContent, '点击复制', '恢复缓存不自动复制');
  assert.equal(clipboardAttempts, 2);

  mount.visible = false;
  syncPage();
  assert.equal(button.parentElement, null);
  mount.visible = true;
  syncPage();
  assert.equal(button.parentElement, mount);

  location.href = page(noteC);
  syncPage();
  await flush();
  deferStart = true;
  const pendingStart = button.click();
  await flush();
  location.href = page(noteB);
  syncPage();
  await flush();
  releaseStart();
  await pendingStart;
  await flush();
  assert.equal(starts.length, 2);
  assert.equal(starts[1].noteId, noteC);
  assert.equal(button.textContent, '点击复制', '迟到响应不能覆盖新笔记');
  assert.equal(clipboardAttempts, 2, '跨笔记迟到结果不能触发复制');

  location.href = 'https://www.xiaohongshu.com/explore';
  syncPage();
  assert.equal(button.parentElement, null, '离开详情页移除入口');
  assert.equal(JSON.parse(read('manifest.json')).background.service_worker, 'background.js', '任务保留在独立后台');
});
