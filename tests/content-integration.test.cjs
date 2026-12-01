const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '../extension');
const read = file => readFileSync(path.join(root, file), 'utf8');

test('内容脚本只解析当前页面媒体，不创建页面按钮', async () => {
  const noteId = 'a'.repeat(24);
  const location = { href: `https://www.xiaohongshu.com/explore/${noteId}`, origin: 'https://www.xiaohongshu.com' };
  const messageListeners = [];
  let onMessage;
  let queriedMounts = false;
  const document = {
    documentElement: {
      appendChild(script) {
        queueMicrotask(() => script.onload());
      },
    },
    querySelectorAll() { queriedMounts = true; return []; },
    createElement(tagName) {
      assert.notEqual(tagName, 'button');
      return {
        src: '',
        onload() {},
        onerror() {},
        remove() {},
      };
    },
  };
  const window = {
    addEventListener(type, listener) {
      if (type === 'message') messageListeners.push(listener);
    },
    postMessage(message) {
      if (message.source !== 'xhs-transcript-content') return;
      const result = {
        media: {
          noteId,
          sourceUrl: location.href,
          url: `https://sns-video.xhscdn.com/${noteId}.mp4`,
          durationSeconds: 20,
          contentType: 'video/mp4',
          sizeBytes: 1024,
        },
        metadata: { title: '离线测试', author: '作者', sourceUrl: location.href, durationSeconds: 20 },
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
  const context = vm.createContext({
    window,
    document,
    location,
    chrome: {
      runtime: {
        getURL: file => `chrome-extension://offline/${file}`,
        onMessage: { addListener(listener) { onMessage = listener; } },
      },
    },
    crypto: { randomUUID: () => 'request-offline' },
    URL,
    console,
    setTimeout: () => 1,
    clearTimeout() {},
  });
  ['src/xhs.js', 'src/sites.js', 'content.js'].forEach(file => {
    vm.runInContext(read(file), context, { filename: file });
  });
  assert.equal(queriedMounts, false);

  const result = await new Promise(resolve => {
    onMessage({ type: 'XHS_EXTRACT_LINK_MEDIA', noteId }, {}, resolve);
  });
  assert.equal(result.ok, true);
  assert.equal(result.result.media.noteId, noteId);

  const rejected = await new Promise(resolve => {
    onMessage({ type: 'XHS_EXTRACT_LINK_MEDIA', noteId: 'b'.repeat(24) }, {}, resolve);
  });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.error, 'CURRENT_ITEM_NOT_IN_PAGE');

  const sender = { called: false };
  const returned = onMessage({ type: 'XHS_GET_TASK', noteId }, {}, () => { sender.called = true; });
  assert.equal(returned, undefined);
  assert.equal(sender.called, false);
});
