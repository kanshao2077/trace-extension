const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync, existsSync } = require('node:fs');
const path = require('node:path');
const { TaskService, MemoryStorage, STORAGE_KEY } = require('../extension/src/tasks.js');

const root = path.join(__dirname, '../extension');
const manifest = JSON.parse(readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const read = file => readFileSync(path.join(root, file), 'utf8');

test('扩展目录包含全部声明资源且不依赖目录外文件', () => {
  assert.equal(manifest.manifest_version, 3);
  const resources = [
    manifest.background.service_worker,
    ...manifest.content_scripts[0].js,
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

test('扩展权限仅限本地任务、定时恢复、标签页、剪贴板和所需域名', () => {
  assert.deepEqual(manifest.permissions.sort(), ['alarms', 'clipboardRead', 'clipboardWrite', 'storage', 'tabs']);
  assert.ok(manifest.host_permissions.includes('https://*.aliyuncs.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xhscdn.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.douyin.com/*'));
  assert.ok(manifest.host_permissions.includes("https://www.iesdouyin.com/*"));
  assert.ok(manifest.host_permissions.includes('https://*.douyinvod.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xhslink.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xyzfm.link/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xiaoyuzhoufm.com/*'));
  assert.ok(manifest.host_permissions.includes('https://*.xyzcdn.net/*'));
  assert.ok(manifest.content_scripts[0].matches.includes('https://www.douyin.com/*'));
  assert.ok(manifest.content_scripts[0].matches.includes('https://www.xiaoyuzhoufm.com/episode/*'));
  assert.ok(manifest.content_scripts[0].js.includes('src/sites.js'));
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
  assert.ok(source.includes('XHS_CONFIG_UPDATED'));
  assert.ok(!source.includes('未进行联网验证'));
});

test('弹层粘贴链接交给后台，保留本地记录、设置与账单入口', () => {
  const source = read('popup.js');
  const html = read('popup.html');
  assert.ok(source.includes("type: 'XHS_START_FROM_URL'"));
  assert.ok(source.includes("type: 'XHS_GET_STATS'"));
  assert.ok(source.includes("type: 'XHS_GET_RECENT'"));
  assert.ok(source.includes('chrome.runtime.openOptionsPage()'));
  assert.ok(read('ui.js').includes('new Blob([task.markdown]'));
  assert.ok(!source.includes('innerHTML'));
  assert.ok(!source.includes('fetch('));
  assert.ok(!source.includes("type: 'XHS_START'"));
  assert.ok(source.includes('recognizeShareLink'));
  assert.ok(source.includes('resizeShareInput'));
  assert.ok(html.includes('言迹 <span>TRACE</span>'));
  assert.ok(html.includes('id="share-input"'));
  assert.ok(html.includes('id="paste-share"'));
  assert.ok(html.includes('id="link-form"'));
  assert.ok(html.includes('id="recent-list"'));
  assert.ok(html.includes('archive.html'));
  assert.ok(html.includes('aria-label="设置"'));
  assert.ok(read('options.html').includes('https://billing.console.aliyun.com/'));
  assert.ok(!html.includes('以阿里云账单为准'));
});

test('内容脚本只提供后台媒体解析，不向页面注入按钮', () => {
  const source = read('content.js');
  assert.ok(source.includes("type !== 'XHS_EXTRACT_LINK_MEDIA'"));
  assert.ok(!source.includes('createElement(\'button\')'));
  assert.ok(!source.includes('xhs-transcript-button'));
  assert.ok(!source.includes('setInterval('));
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

test('缺少媒体大小时后台先预检，媒体拒绝时不进入收费提交', async () => {
  const vm = require('node:vm');
  const calls = [];
  const context = vm.createContext({
    chrome: {
      storage: { local: { async get() { return {}; }, async set() {} } },
      alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
      tabs: { async sendMessage() {} },
      runtime: { onMessage: { addListener() {} }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
      action: { onClicked: { addListener() {} } },
    },
    console,
    structuredClone,
    URL,
    Headers,
    setTimeout: () => 1,
    clearTimeout() {},
    fetch: async (url, options = {}) => {
      calls.push({ url, method: options.method || 'GET' });
      if (url.includes('denied-audio')) return { ok: false, status: 403, headers: new Headers() };
      return {
        ok: true,
        status: options.method === 'HEAD' ? 200 : 206,
        headers: new Headers({
          'content-type': 'audio/mpeg',
          'content-length': options.method === 'HEAD' ? '3048576' : '1',
          'content-range': 'bytes 0-0/3048576',
        }),
      };
    },
    importScripts(...files) {
      files.forEach(file => {
        if (file === 'src/xhs.js') vm.runInContext(read(file), context, { filename: file });
      });
    },
  });
  vm.runInContext(read('background.js'), context, { filename: 'background.js' });
  const withProbedMedia = vm.runInContext('withProbedMedia', context);
  const payload = {
    noteId: 'xiaoyuzhou:' + 'c'.repeat(24),
    media: {
      noteId: 'xiaoyuzhou:' + 'c'.repeat(24),
      sourceUrl: `https://www.xiaoyuzhoufm.com/episode/${'c'.repeat(24)}`,
      url: 'https://media.xyzcdn.net/audio.mp3',
      durationSeconds: 180,
      contentType: '',
      sizeBytes: null,
    },
    metadata: { title: '播客', author: '节目', source: '小宇宙' },
  };
  const probed = await withProbedMedia(payload);
  assert.equal(probed.media.sizeBytes, 3048576);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'HEAD');
  await assert.rejects(withProbedMedia({
    ...payload,
    media: { ...payload.media, url: 'https://media.xyzcdn.net/denied-audio.mp3' },
  }), /MEDIA_PROBE_HTTP_403/);
});

test('小宇宙链接在后台直接解析并提交，同链接不重复创建收费任务', async () => {
  const vm = require('node:vm');
  const episodeId = 'd'.repeat(24);
  const pageUrl = `https://www.xiaoyuzhoufm.com/episode/${episodeId}`;
  const mediaUrl = 'https://media.xyzcdn.net/offline-test.m4a';
  const html = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'PodcastEpisode', name: '离线单集', timeRequired: 'PT10M',
    associatedMedia: { contentUrl: mediaUrl }, partOfSeries: { name: '离线播客' },
  })}</script>`;
  const stored = {
    xhsTranscriptConfigV1: { apiKey: 'sk-offline-test', baseUrl: 'https://dashscope.aliyuncs.com/api/v1' },
  };
  const listener = () => ({ addListener() {} });
  let pageReads = 0;
  let mediaProbes = 0;
  let submitCalls = 0;
  let temporaryTabs = 0;
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: structuredClone(stored[key]) }; },
      async set(values) { Object.assign(stored, structuredClone(values)); },
    } },
    alarms: { create() {}, clear() {}, onAlarm: listener() },
    tabs: {
      async create() { temporaryTabs += 1; throw new Error('UNEXPECTED_TEMPORARY_TAB'); },
      async sendMessage() {},
    },
    runtime: { onMessage: listener(), onInstalled: listener(), onStartup: listener() },
    action: { onClicked: listener() },
  };
  const context = vm.createContext({
    chrome,
    console,
    structuredClone,
    URL,
    Headers,
    setTimeout: () => 1,
    clearTimeout() {},
    fetch: async function (url, options = {}) {
      if (url === pageUrl) {
        pageReads += 1;
        return { ok: true, status: 200, text: async () => html };
      }
      if (url === mediaUrl) {
        mediaProbes += 1;
        return {
          ok: true, status: 200,
          headers: new Headers({ 'content-type': 'audio/mp4', 'content-length': '204800' }),
        };
      }
      if (options.method === 'POST') {
        submitCalls += 1;
        return { ok: true, status: 200, text: async () => JSON.stringify({ output: { task_id: 'task-link' } }) };
      }
      throw new Error(`UNEXPECTED_FETCH:${url}`);
    },
    importScripts(...files) {
      files.forEach(file => vm.runInContext(read(file), context, { filename: file }));
    },
  });
  vm.runInContext(read('background.js'), context, { filename: 'background.js' });
  const handleMessage = vm.runInContext('handleMessage', context);
  const first = await handleMessage({ type: 'XHS_START_FROM_URL', url: pageUrl }, {});
  const second = await handleMessage({ type: 'XHS_START_FROM_URL', url: pageUrl }, {});
  assert.equal(first.task.noteId, `xiaoyuzhou:${episodeId}`);
  assert.equal(first.task.taskId, 'task-link');
  assert.equal(first.task.status, 'submitted');
  assert.equal(first.task.metadata.source, '小宇宙');
  assert.equal(second.task.taskId, 'task-link');
  assert.equal(pageReads, 1);
  assert.equal(mediaProbes, 1);
  assert.equal(submitCalls, 1);
  assert.equal(temporaryTabs, 0);
});

test('短链先解析到详情页，临时后台标签只提取媒体并立即关闭', async () => {
  const vm = require('node:vm');
  const finalUrl = 'https://www.douyin.com/video/7694940173372575014';
  const result = {
    media: {
      noteId: 'douyin:7694940173372575014', sourceUrl: finalUrl,
      url: 'https://v26-web.douyinvod.com/offline.mp4', durationSeconds: 30,
      contentType: 'video/mp4', sizeBytes: null,
    },
    metadata: { title: '离线视频', source: '抖音', sourceUrl: finalUrl, durationSeconds: 30 },
  };
  const removed = [];
  const chrome = {
    storage: { local: { async get() { return {}; }, async set() {} } },
    alarms: { create() {}, clear() {}, onAlarm: { addListener() {} } },
    tabs: {
      async get() { return { title: '抖音' }; },
      async create(options) { return { id: 77, url: options.url }; },
      async sendMessage(tabId, message) {
        assert.equal(tabId, 77);
        assert.equal(message.noteId, 'douyin:7694940173372575014');
        return { ok: true, result };
      },
      async remove(tabId) { removed.push(tabId); },
    },
    runtime: { onMessage: { addListener() {} }, onInstalled: { addListener() {} }, onStartup: { addListener() {} } },
    action: { onClicked: { addListener() {} } },
  };
  const context = vm.createContext({
    chrome,
    console,
    structuredClone,
    URL,
    Headers,
    setTimeout(callback) { callback(); return 1; },
    clearTimeout() {},
    fetch: async () => ({ ok: true, status: 200, url: finalUrl }),
    importScripts(...files) {
      files.forEach(file => {
        if (['src/xhs.js', 'src/sites.js'].includes(file)) {
          vm.runInContext(read(file), context, { filename: file });
        }
      });
    },
  });
  vm.runInContext(read('background.js'), context, { filename: 'background.js' });
  const resolved = await vm.runInContext('resolveShareUrl', context)('复制打开抖音 https://v.douyin.com/abc123/，看看');
  assert.equal(resolved, finalUrl);
  const extracted = await vm.runInContext('extractFromTemporaryTab', context)(resolved, 'douyin:7694940173372575014');
  assert.equal(extracted, result);
  assert.deepEqual(removed, [77]);
});

test('关闭弹层后提取记录仍可读取，Worker 重启后闹钟恢复提取', async () => {
  const vm = require('node:vm');
  const store = {}, alarms = new Set();
  function worker(start) {
    const listener = {addListener(){}};
    const chrome = {
      storage:{local:{
        get:async k=>k===null ? structuredClone(store) : {[k]:structuredClone(store[k])},
        set:async v=>Object.assign(store,structuredClone(v)),
      }},
      alarms:{onAlarm:listener,create:async k=>alarms.add(k),clear:async k=>alarms.delete(k)},
      runtime:{onMessage:listener,onInstalled:listener,onStartup:listener},
    };
    const ctx=vm.createContext({chrome,crypto,URL,TextEncoder,importScripts(){},
      XhsSites:{extractShareUrl:v=>v},start});
    vm.runInContext(read('background.js'),ctx);
    vm.runInContext('startFromLink = start',ctx);
    return ctx;
  }
  const first=worker(()=>new Promise(()=>{}));
  const {jobKey}=await vm.runInContext('enqueueLink',first)('https://v.douyin.com/example/');
  assert.equal(store[jobKey].status,'extracting');
  assert.ok(alarms.has(jobKey));
  const second=worker(async()=>({noteId:'douyin:1234567890123'}));
  await vm.runInContext('runJob',second)(jobKey);
  assert.equal(store[jobKey].noteId,'douyin:1234567890123');
  assert.equal(alarms.has(jobKey),false);
});

test('原标签页没有接收脚本时后台重新打开同一作品，保留原页',async()=>{
  const vm=require('node:vm');
  const url='https://www.douyin.com/video/7664088717505662271',id='douyin:7664088717505662271';
  const removed=[];
  const listener={addListener(){}};
  const chrome={alarms:{onAlarm:listener},runtime:{onMessage:listener,onInstalled:listener,onStartup:listener},
    tabs:{query:async()=>[{id:2,url,active:true}],get:async()=>({title:'作品'}),
      create:async opts=>{assert.equal(opts.url,url);return {id:3};},
      sendMessage:async tab=>{if(tab===2)throw Error('Receiving end does not exist');return {ok:true,result:{media:{sizeBytes:4096},metadata:{}}};},
      remove:async tab=>removed.push(tab)}};
  const ctx=vm.createContext({chrome,importScripts(){},setTimeout:f=>queueMicrotask(f),
    XhsSites:{extractShareUrl:x=>x,detectSite:()=>({site:'douyin',itemId:id})}});
  vm.runInContext(read('background.js'),ctx);
  vm.runInContext("getService = async () => ({get:async()=>null,start:async()=>({status:'submission_unknown'})})",ctx);
  await vm.runInContext('performLinkStart',ctx)(url);
  assert.deepEqual(removed,[3]);
});
