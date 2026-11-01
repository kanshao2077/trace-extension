const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const { viewForTask } = require('../extension/src/view-state.js');
const { TaskService, MemoryStorage, STORAGE_KEY } = require('../extension/src/tasks.js');

const root = path.join(__dirname, '../extension');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const read = file => readFileSync(path.join(root, file), 'utf8');

test('扩展目录包含全部声明资源且不依赖目录外文件', () => {
  assert.equal(manifest.manifest_version, 3);
  const resources = [
    manifest.background.service_worker,
    ...manifest.content_scripts[0].js,
    ...manifest.content_scripts[0].css,
    ...manifest.web_accessible_resources[0].resources,
    manifest.options_ui.page,
    manifest.action.default_popup,
    ...Object.values(manifest.icons),
    ...Object.values(manifest.action.default_icon),
    'icons/icon.svg',
    'options.css', 'options.js', 'popup.css', 'popup.js', 'src/dashscope.js',
  ];
  resources.forEach(file => {
    assert.ok(!file.startsWith('..'), file);
    assert.equal(existsSync(path.join(root, file)), true, file);
  });
  [16, 32, 48, 128].forEach(size => {
    const png = readFileSync(path.join(root, `icons/icon${size}.png`));
    assert.equal(png.readUInt32BE(16), size);
    assert.equal(png.readUInt32BE(20), size);
  });
});

test('扩展权限仅限本地任务、定时恢复、标签页和所需域名', () => {
  assert.deepEqual(manifest.permissions.sort(), ['alarms', 'storage', 'tabs']);
  assert.ok(manifest.host_permissions.includes('https://*.aliyuncs.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xhscdn.com/*'));
  assert.ok(!JSON.stringify(manifest).includes('unsafe_eval'));
});

test('页面桥接不接触 API Key，只按当前笔记 ID 提取', () => {
  const source = read('page-world.js');
  const extractor = read('src/xhs.js');
  assert.ok(!source.includes('apiKey'));
  assert.ok(source.includes('message.noteId !== noteId'));
  assert.ok(source.includes('window.__INITIAL_STATE__'));
  assert.ok(extractor.includes('noteDetailMap'));
});

test('设置页免费检查没有 fetch、提交转写或示例音频', () => {
  const source = read('options.js');
  assert.ok(!source.includes('fetch('));
  assert.ok(!source.includes('.submit('));
  assert.ok(source.includes('未进行联网验证'));
});

test('弹层只读本地统计，提供设置与账单入口', () => {
  const source = read('popup.js');
  const html = read('popup.html');
  assert.ok(source.includes("type: 'XHS_GET_STATS'"));
  assert.ok(source.includes("type: 'XHS_GET_RECENT'"));
  assert.ok(source.includes('chrome.runtime.openOptionsPage()'));
  assert.ok(source.includes('new Blob([task.markdown]'));
  assert.ok(!source.includes('innerHTML'));
  assert.ok(!source.includes('fetch('));
  assert.ok(!source.includes('XHS_START'));
  assert.ok(html.includes('id="recent-list"'));
  assert.ok(html.includes('https://billing.console.aliyun.com/'));
  assert.ok(html.includes('不是阿里云实时账单'));
});

test('按钮覆盖默认、识别、复制、失败和提交未知状态', () => {
  assert.equal(viewForTask(null).label, '复制口播');
  assert.equal(viewForTask({ status: 'submitted' }).label, '正在识别…');
  assert.equal(viewForTask({ status: 'completed' }, { copied: true }).label, '已复制 ✓');
  assert.equal(viewForTask({ status: 'completed' }, { copied: false }).label, '点击复制');
  assert.equal(viewForTask({ status: 'failed' }).label, '提取失败 · 重试');
  assert.equal(viewForTask({ status: 'submission_unknown' }).disabled, true);
  assert.equal(viewForTask({ status: 'submission_unknown', error: 'network timeout' }).disabled, true);
  assert.equal(viewForTask({ status: 'submission_unknown', error: 'API_KEY_NOT_CONFIGURED' }).label, '设置 Key 后重试');
  assert.equal(viewForTask({ status: 'submission_unknown', error: 'API_KEY_NOT_CONFIGURED' }).disabled, false);
  assert.equal(viewForTask({ status: 'submission_unknown', taskId: null, error: "Failed to execute 'fetch': Illegal invocation" }).label, '提交失败 · 重试');
  assert.equal(viewForTask({ status: 'submission_unknown', taskId: null, error: "Failed to execute 'fetch': Illegal invocation" }).disabled, false);
  assert.equal(viewForTask({ status: 'submission_unknown', taskId: 'remote-task', error: 'Illegal invocation' }).disabled, true, '已有远端任务 ID 时禁止重复提交');
  assert.match(viewForTask({ status: 'submission_unknown', error: 'network timeout' }).detail, /避免重复扣费/);
  assert.equal(viewForTask({ status: 'failed', error: 'MEDIA_EXTRACTION_TIMEOUT' }).label, '视频读取失败 · 重试');
  assert.match(viewForTask({ status: 'failed', error: 'MEDIA_EXTRACTION_TIMEOUT' }).detail, /等待视频加载完成/);
  assert.equal(viewForTask({ status: 'submission_unknown', taskId: null, error: 'DASHSCOPE_SUBMIT_HTTP_401: denied' }).label, 'Key 被拒绝 · 重试');
  assert.equal(viewForTask({ status: 'submission_unknown', taskId: null, error: 'DASHSCOPE_SUBMIT_HTTP_401: denied' }).disabled, false);
  assert.match(viewForTask({ status: 'submission_unknown', taskId: null, error: 'DASHSCOPE_SUBMIT_HTTP_404: missing' }).detail, /服务地址/);
});

test('扩展重启可枚举已持久化的活动任务并排除完成结果', async () => {
  const storage = new MemoryStorage({
    [STORAGE_KEY]: {
      tasks: {
        a: { noteId: 'a', taskId: 'task-a', status: 'submitted' },
        b: { noteId: 'b', taskId: 'task-b', status: 'processing' },
        c: { noteId: 'c', taskId: 'task-c', status: 'completed' },
        d: { noteId: 'd', taskId: null, status: 'submission_unknown' },
      },
      completedOrder: ['c'],
    },
  });
  const service = new TaskService({ storage, client: {} });
  assert.deepEqual(await service.activeNoteIds(), ['a', 'b']);
});

test('本地统计只汇总成功时长并单独标记活动与待确认任务', async () => {
  const storage = new MemoryStorage({
    [STORAGE_KEY]: {
      tasks: {
        a: { noteId: 'a', status: 'completed', metadata: { durationSeconds: 18.934 } },
        b: { noteId: 'b', status: 'completed', metadata: { durationSeconds: 61.066 } },
        c: { noteId: 'c', status: 'completed', metadata: {} },
        d: { noteId: 'd', taskId: 'task-d', status: 'processing' },
        e: { noteId: 'e', status: 'submission_unknown' },
      },
      completedOrder: ['a', 'b', 'c'],
    },
  });
  const service = new TaskService({ storage, client: {} });
  assert.deepEqual(await service.getStats(), {
    completedCount: 3,
    activeCount: 1,
    attentionCount: 1,
    durationSeconds: 80,
    retainedLimit: 20,
  });
});

test('最近记录按完成顺序返回可复制稿件且不包含任务或媒体字段', async () => {
  const storage = new MemoryStorage({
    [STORAGE_KEY]: {
      tasks: {
        a: {
          noteId: 'a', taskId: 'secret-task', status: 'completed', media: { url: 'secret-media' },
          metadata: { title: '第一条', author: '作者', durationSeconds: 18.934 },
          result: { markdown: '# 第一条', savedAt: 100 },
        },
        b: { noteId: 'b', status: 'failed' },
        c: {
          noteId: 'c', status: 'completed', metadata: { title: '第二条' },
          result: { markdown: '# 第二条', savedAt: 200 },
        },
      },
      completedOrder: ['c', 'missing', 'b', 'a'],
    },
  });
  const service = new TaskService({ storage, client: {} });
  const recent = await service.getRecent();
  assert.deepEqual(recent.map(task => task.noteId), ['c', 'a']);
  assert.equal(recent[1].markdown, '# 第一条');
  assert.equal(recent[1].durationSeconds, 18.934);
  assert.ok(!('taskId' in recent[1]));
  assert.ok(!('media' in recent[1]));
});

test('后台并发消息共享任务队列，保存配置后刷新服务', async () => {
  const vm = require('node:vm');
  const noteId = 'a'.repeat(24);
  const sourceUrl = `https://www.xiaohongshu.com/explore/${noteId}`;
  const stored = {
    xhsTranscriptConfigV1: { apiKey: 'sk-offline-test', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' },
  };
  const listener = () => ({ addListener() {} });
  const chrome = {
    storage: { local: {
      async get(key) {
        await new Promise(resolve => setImmediate(resolve));
        return { [key]: structuredClone(stored[key]) };
      },
      async set(values) { Object.assign(stored, structuredClone(values)); },
    } },
    alarms: { create() {}, clear() {}, onAlarm: listener() },
    tabs: { async sendMessage() {} },
    runtime: { onMessage: listener(), onInstalled: listener(), onStartup: listener() },
    action: { onClicked: listener() },
  };
  let submitCalls = 0;
  let release;
  let workerGlobal;
  const gate = new Promise(resolve => { release = resolve; });
  const json = value => ({ ok: true, text: async () => JSON.stringify(value) });
  const context = vm.createContext({
    chrome,
    console,
    structuredClone,
    URL,
    setTimeout: () => 1,
    clearTimeout() {},
    fetch: async function (url, options = {}) {
      if (this !== workerGlobal) throw new TypeError("Failed to execute 'fetch': Illegal invocation");
      if (options.method === 'POST') {
        submitCalls += 1;
        await gate;
        return json({ output: { task_id: 'task-shared' } });
      }
      return json({ output: { task_status: 'PENDING' } });
    },
    importScripts(...files) {
      files.forEach(file => vm.runInContext(read(file), context, { filename: file }));
    },
  });
  workerGlobal = vm.runInContext('globalThis', context);
  vm.runInContext(read('background.js'), context, { filename: 'background.js' });
  const handleMessage = vm.runInContext('handleMessage', context);
  const payload = {
    noteId,
    media: {
      noteId, sourceUrl, url: `https://sns-video.xhscdn.com/${noteId}.mp4`,
      durationSeconds: 20, contentType: 'video/mp4', sizeBytes: 1024,
    },
    metadata: { title: '离线测试', author: '作者', sourceUrl, durationSeconds: 20 },
  };
  const starts = [
    handleMessage({ type: 'XHS_START', payload }, {}),
    handleMessage({ type: 'XHS_START', payload }, {}),
  ];
  release();
  await Promise.all(starts);
  assert.equal(submitCalls, 1);
  const updated = await handleMessage({ type: 'XHS_CONFIG_UPDATED' }, {});
  assert.equal(updated.updated, true);
  assert.equal(vm.runInContext('servicePromise === null', context), true);
  assert.ok(read('options.js').includes("type: 'XHS_CONFIG_UPDATED'"));

  const missingNoteId = 'b'.repeat(24);
  const missingSourceUrl = `https://www.xiaohongshu.com/explore/${missingNoteId}`;
  stored.xhsTranscriptConfigV1 = {};
  await handleMessage({ type: 'XHS_CONFIG_UPDATED' }, {});
  await assert.rejects(handleMessage({ type: 'XHS_START', payload: {
    noteId: missingNoteId,
    media: {
      ...payload.media, noteId: missingNoteId, sourceUrl: missingSourceUrl,
      url: `https://sns-video.xhscdn.com/${missingNoteId}.mp4`,
    },
    metadata: { ...payload.metadata, sourceUrl: missingSourceUrl },
  } }, {}), /API_KEY_NOT_CONFIGURED/);
  assert.equal(submitCalls, 1, '未配置 Key 时不能发起收费 POST');
  assert.equal(stored.xhsTranscriptTasksV1.tasks[missingNoteId], undefined, '未配置 Key 时不能留下未知任务');
});
