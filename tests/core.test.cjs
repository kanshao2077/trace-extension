const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseXhsNoteId,
  selectCurrentNoteMedia,
  validateMediaForSubmission,
  probeMedia,
} = require('../extension/src/xhs.js');
const {
  detectSite, extractShareUrl, extractCurrentMedia, extractXiaoyuzhouHtml, parseIsoDuration,
} = require('../extension/src/sites.js');
const { parseTranscriptionResult, buildMarkdown } = require('../extension/src/transcript.js');
const { checkLocalApiKey, DashScopeClient } = require('../extension/src/dashscope.js');
const { TaskService, MemoryStorage, STORAGE_KEY } = require('../extension/src/tasks.js');

const NOTE_A = 'a'.repeat(24);
const NOTE_B = 'b'.repeat(24);
const page = id => `https://www.xiaohongshu.com/explore/${id}?xsec_token=test`;
const media = (id = NOTE_A) => ({
  noteId: id,
  sourceUrl: page(id),
  url: `https://sns-video.xhscdn.com/stream/${id}.mp4`,
  durationSeconds: 62,
  contentType: 'video/mp4',
  sizeBytes: 1024 * 1024,
});
const metadata = (id = NOTE_A) => ({
  title: '测试标题', author: '测试作者', sourceUrl: page(id), durationSeconds: 62,
});

function seedSubmitted(storage, id = NOTE_A) {
  storage.data[STORAGE_KEY] = {
    tasks: {
      [id]: {
        noteId: id, status: 'submitted', taskId: 'task-123', media: media(id),
        metadata: metadata(id), result: null, error: null, createdAt: 1, updatedAt: 1,
      },
    },
    completedOrder: [],
  };
}

test('只接受小红书详情页中的当前笔记 ID', () => {
  assert.equal(parseXhsNoteId(page(NOTE_A)), NOTE_A);
  assert.equal(parseXhsNoteId('https://www.xiaohongshu.com/explore'), '');
  assert.equal(parseXhsNoteId(`https://example.com/explore/${NOTE_A}`), '');
});

test('识别小红书、抖音与小宇宙详情页的稳定项目 ID', () => {
  assert.deepEqual(detectSite(page(NOTE_A)), { site: 'xhs', itemId: NOTE_A, label: '小红书' });
  assert.deepEqual(detectSite('https://www.douyin.com/video/7694940173372575014'), {
    site: 'douyin', itemId: 'douyin:7694940173372575014', label: '抖音',
  });
  assert.deepEqual(detectSite(`https://www.xiaoyuzhoufm.com/episode/${NOTE_A}`), {
    site: 'xiaoyuzhou', itemId: `xiaoyuzhou:${NOTE_A}`, label: '小宇宙',
  });
  assert.equal(detectSite('https://example.com/video/1234567890'), null);
});

test('从整段分享文案提取链接并去掉中文尾部标点', () => {
  const url = 'https://v.douyin.com/abc123/';
  assert.equal(extractShareUrl(`7.89 复制打开抖音 ${url}，看看这个视频`), url);
  assert.equal(extractShareUrl('没有链接'), '');
});

test('小宇宙后台可直接从 HTML 读取原始音频和节目信息', () => {
  const pageUrl = `https://www.xiaoyuzhoufm.com/episode/${NOTE_A}`;
  const html = `
    <html><head>
      <meta property="og:title" content="备用标题">
      <meta property="og:audio" content="https://media.xyzcdn.net/fallback.mp3">
      <script type="application/ld+json">{
        "@type":"PodcastEpisode",
        "name":"测试单集",
        "timeRequired":"PT1H2M3S",
        "associatedMedia":{"contentUrl":"https://media.xyzcdn.net/main.m4a"},
        "partOfSeries":{"name":"测试播客"}
      }</script>
    </head></html>`;
  const result = extractXiaoyuzhouHtml(html, pageUrl);
  assert.equal(result.media.url, 'https://media.xyzcdn.net/main.m4a');
  assert.equal(result.media.durationSeconds, 3723);
  assert.equal(result.metadata.title, '测试单集');
  assert.equal(result.metadata.author, '测试播客');
  assert.equal(result.metadata.source, '小宇宙');
});

test('抖音提取绑定当前视频元素、来源页和站点元数据', () => {
  const pageUrl = 'https://www.douyin.com/video/7694940173372575014';
  const video = {
    currentSrc: 'https://v26-web.douyinvod.com/video/7694940173372575014.mp4?sign=fixture',
    duration: 58.6,
    readyState: 4,
    paused: false,
    ended: false,
    getBoundingClientRect: () => ({ width: 720, height: 1280 }),
  };
  const meta = { content: '抖音口播标题' };
  meta.getAttribute = name => name === 'content' ? meta.content : null;
  const documentRef = {
    title: '',
    querySelector: selector => selector === 'meta[property="og:title"]' ? meta : null,
    querySelectorAll: selector => selector === 'video' ? [video] : [],
    defaultView: { innerWidth: 1440, innerHeight: 900 },
  };
  const result = extractCurrentMedia(documentRef, pageUrl);
  assert.equal(result.media.noteId, 'douyin:7694940173372575014');
  assert.equal(result.media.sourceUrl, pageUrl);
  assert.match(result.media.url, /^https:\/\/v26-web\.douyinvod\.com\//);
  assert.equal(result.media.durationSeconds, 58.6);
  assert.equal(result.media.sizeBytes, null);
  assert.equal(result.metadata.title, '抖音口播标题');
  assert.equal(result.metadata.source, '抖音');
  assert.equal(validateMediaForSubmission(result.media, { allowMissingSize: true }), true);
});

test('小宇宙提取优先读取 PodcastEpisode 结构化数据', () => {
  const pageUrl = `https://www.xiaoyuzhoufm.com/episode/${NOTE_A}`;
  const script = {
    textContent: JSON.stringify({
      '@context': 'https://schema.org/',
      '@type': 'PodcastEpisode',
      name: 'E40 离散：像素狂热 Pixel Fever',
      timeRequired: 'PT72M',
      associatedMedia: { '@type': 'MediaObject', contentUrl: 'https://media.xyzcdn.net/audio.m4a' },
      partOfSeries: { '@type': 'PodcastSeries', name: '落日间' },
    }),
  };
  const documentRef = {
    title: '',
    querySelector: () => null,
    querySelectorAll: selector => selector === 'script[type="application/ld+json"]' ? [script] : [],
    defaultView: { innerWidth: 1440, innerHeight: 900 },
  };
  const result = extractCurrentMedia(documentRef, pageUrl);
  assert.equal(result.media.noteId, `xiaoyuzhou:${NOTE_A}`);
  assert.equal(result.media.url, 'https://media.xyzcdn.net/audio.m4a');
  assert.equal(result.media.durationSeconds, 4320);
  assert.equal(result.metadata.title, 'E40 离散：像素狂热 Pixel Fever');
  assert.equal(result.metadata.author, '落日间');
  assert.equal(result.metadata.source, '小宇宙');
  assert.equal(parseIsoDuration('PT1H12M'), 4320);
});

test('真实结构 fixture 只读取当前 noteDetailMap 并解析 mediaV2', () => {
  const { extractCurrentNoteFromState } = require('../extension/src/xhs.js');
  const state = { note: { noteDetailMap: {
    [NOTE_A]: { note: {
      type: 'video', title: '真实结构样本', user: { nickname: '作者' },
      video: { mediaV2: JSON.stringify({
        video: { duration: 19 },
        stream: { EF4: [{
          master_url: `http://sns-video-v2.xhscdn.com/stream/${NOTE_A}.mp4?sign=fixture`,
          duration: 18934, size: 3081193, format: 'mp4',
        }] },
      }) },
    } },
    [NOTE_B]: { note: { type: 'video', title: '旧视频' } },
  } } };
  const result = extractCurrentNoteFromState({ pageUrl: page(NOTE_A), state });
  assert.equal(result.media.noteId, NOTE_A);
  assert.match(result.media.url, /^https:\/\//);
  assert.equal(result.media.durationSeconds, 18.934);
  assert.equal(result.media.sizeBytes, 3081193);
  assert.equal(result.metadata.title, '真实结构样本');
  assert.equal(validateMediaForSubmission(result.media), true);
  state.note.noteDetailMap[NOTE_A].note.type = 'normal';
  assert.throws(() => extractCurrentNoteFromState({ pageUrl: page(NOTE_A), state }), /NOT_VIDEO/);
});

test('当前视频优先，旧视频和预加载候选不能压过当前笔记', () => {
  const current = { noteId: NOTE_A, url: 'https://cdn.example/current.mp4' };
  const result = selectCurrentNoteMedia({
    pageUrl: page(NOTE_A),
    candidates: [{ noteId: NOTE_B, url: 'https://cdn.example/stale.mp4' }, current],
    activeVideo: { currentSrc: current.url, duration: 42.4 },
  });
  assert.equal(result.url, current.url);
  assert.equal(result.noteId, NOTE_A);
  assert.equal(result.durationSeconds, 42.4);
});

test('MSE blob 当前视频按时长选择同笔记的最小媒体变体', () => {
  const result = selectCurrentNoteMedia({
    pageUrl: page(NOTE_A),
    candidates: [
      { noteId: NOTE_B, url: 'https://cdn.example/stale.mp4', durationSeconds: 82.6, sizeBytes: 1 },
      { noteId: NOTE_A, url: 'https://cdn.example/large.mp4', durationSeconds: 82.634, sizeBytes: 15_000_000 },
      { noteId: NOTE_A, url: 'https://cdn.example/small.mp4', durationSeconds: 82.616, sizeBytes: 11_000_000 },
      { noteId: NOTE_A, url: 'https://cdn.example/other.mp4', durationSeconds: 30, sizeBytes: 1 },
    ],
    activeVideo: { currentSrc: 'blob:https://www.xiaohongshu.com/current', duration: 82.663 },
  });
  assert.equal(result.url, 'https://cdn.example/small.mp4');
  assert.equal(result.noteId, NOTE_A);
  assert.equal(result.durationSeconds, 82.663);
});

test('图文页、跨笔记活动和多义候选均安全失败', () => {
  assert.throws(() => selectCurrentNoteMedia({ pageUrl: page(NOTE_A) }), /CURRENT_NOTE_MEDIA_NOT_FOUND/);
  assert.throws(() => selectCurrentNoteMedia({
    pageUrl: page(NOTE_A),
    candidates: [{ noteId: NOTE_B, url: 'https://cdn.example/stale.mp4' }],
    activeVideo: { currentSrc: 'https://cdn.example/stale.mp4' },
  }), /ACTIVE_VIDEO_NOT_BOUND_TO_CURRENT_NOTE/);
  assert.throws(() => selectCurrentNoteMedia({
    pageUrl: page(NOTE_A),
    candidates: [
      { noteId: NOTE_A, url: 'https://cdn.example/one.mp4' },
      { noteId: NOTE_A, url: 'https://cdn.example/two.mp4' },
    ],
  }), /AMBIGUOUS_CURRENT_NOTE_MEDIA/);
});

test('媒体提交前检查拒绝未知时长、大小和不支持类型', () => {
  assert.equal(validateMediaForSubmission(media()), true);
  assert.throws(() => validateMediaForSubmission({ ...media(), durationSeconds: null }), /DURATION_UNKNOWN/);
  assert.throws(() => validateMediaForSubmission({ ...media(), sizeBytes: null }), /SIZE_UNKNOWN/);
  assert.throws(() => validateMediaForSubmission({ ...media(), contentType: 'text/html' }), /TYPE_UNSUPPORTED/);
  assert.throws(() => validateMediaForSubmission({ ...media(), noteId: NOTE_B }), /NOT_BOUND/);
  const douyinMedia = {
    noteId: 'douyin:7694940173372575014',
    sourceUrl: 'https://www.douyin.com/video/7694940173372575014',
    url: 'https://v26-web.douyinvod.com/video.mp4',
    durationSeconds: 58,
    contentType: 'video/mp4',
    sizeBytes: null,
  };
  assert.equal(validateMediaForSubmission(douyinMedia, { allowMissingSize: true }), true);
  assert.throws(() => validateMediaForSubmission({
    ...douyinMedia,
    noteId: 'douyin:7694940173372575015',
  }), /NOT_BOUND/);
});

test('媒体预检只发送 HEAD 并读取真实响应头', async () => {
  let method;
  const result = await probeMedia(async (url, options) => {
    method = options.method;
    return { ok: true, headers: new Headers({ 'content-type': 'video/mp4', 'content-length': '2048' }) };
  }, media().url);
  assert.equal(method, 'HEAD');
  assert.deepEqual(result, { contentType: 'video/mp4', sizeBytes: 2048 });
});

test('媒体预检在 HEAD 失败时用 Range 请求读取总大小', async () => {
  const methods = [];
  const result = await probeMedia(async (url, options) => {
    methods.push(options.method);
    if (options.method === 'HEAD') return { ok: false, status: 405, headers: new Headers() };
    return {
      ok: true,
      status: 206,
      headers: new Headers({
        'content-type': 'audio/mpeg',
        'content-length': '1',
        'content-range': 'bytes 0-0/3048576',
      }),
    };
  }, 'https://media.xyzcdn.net/audio.mp3');
  assert.deepEqual(methods, ['HEAD', 'GET']);
  assert.deepEqual(result, { contentType: 'audio/mpeg', sizeBytes: 3048576 });
});

test('解析嵌套句子时间戳，无语音时不伪造文本', () => {
  const sentences = parseTranscriptionResult({ transcripts: [{
    text: '整段文本',
    sentences: [
      { begin_time: 100, end_time: 900, text: '第一句。' },
      { begin_time: 12000, end_time: 13000, text: 'Second sentence.' },
    ],
  }] });
  assert.deepEqual(sentences.map(item => item.beginTimeMs), [100, 12000]);
  assert.throws(() => parseTranscriptionResult({ transcripts: [{ text: '', sentences: [] }] }), /NO_SPEECH/);
});

test('Markdown 使用真实元数据和时间戳，不包含临时 CDN 地址', () => {
  const output = buildMarkdown({
    ...metadata(), sourceLabel: '小红书', sentences: [
      { beginTimeMs: 0, text: '你好。' },
      { beginTimeMs: 12000, text: '世界。' },
    ],
  });
  assert.match(output, /^# 测试标题\n\n- 来源：小红书\n- 作者：测试作者/);
  assert.match(output, /- 时长：01:02/);
  assert.match(output, /\[00:00\] 你好。\n\n\[00:12\] 世界。/);
  assert.ok(!output.includes('xhscdn'));
});

test('Key 免费检查不联网，也不声称远端有效', () => {
  let calls = 0;
  const fetchImpl = async () => { calls += 1; };
  assert.deepEqual(checkLocalApiKey(' sk-local '), { configured: true, remotelyVerified: false });
  assert.equal(checkLocalApiKey('').configured, false);
  new DashScopeClient({ apiKey: 'sk-local', fetchImpl });
  assert.equal(calls, 0);
});

test('连续点击与并发 start 最多提交一次收费 POST', async () => {
  let submitCalls = 0;
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const client = {
    async submit() { submitCalls += 1; await gate; return 'task-1'; },
    async fetchTask() { return { output: { task_status: 'PENDING' } }; },
  };
  const service = new TaskService({ storage: new MemoryStorage(), client });
  const first = service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  const second = service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  release();
  await Promise.all([first, second]);
  assert.equal(submitCalls, 1);
});

test('任务键、媒体与来源页必须是同一笔记', async () => {
  let submitCalls = 0;
  const service = new TaskService({
    storage: new MemoryStorage(),
    client: { async submit() { submitCalls += 1; } },
  });
  await assert.rejects(
    () => service.start({ noteId: NOTE_B, media: media(NOTE_A), metadata: metadata(NOTE_A) }),
    /REQUEST_NOTE_ID_MISMATCH/
  );
  assert.equal(submitCalls, 0);
});

test('Worker 重启遇到提交结果未知状态时绝不自动重试', async () => {
  const storage = new MemoryStorage();
  storage.data[STORAGE_KEY] = {
    tasks: { [NOTE_A]: { noteId: NOTE_A, status: 'submission_unknown', taskId: null } },
    completedOrder: [],
  };
  let submitCalls = 0;
  const service = new TaskService({
    storage,
    client: { async submit() { submitCalls += 1; return 'unexpected'; } },
  });
  const task = await service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  assert.equal(task.status, 'submission_unknown');
  assert.equal(submitCalls, 0);
});

test('提交请求抛错后保留未知状态，后续点击不重复扣费', async () => {
  let submitCalls = 0;
  const service = new TaskService({
    storage: new MemoryStorage(),
    client: { async submit() { submitCalls += 1; throw new Error('network timeout'); } },
  });
  const first = await service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  const second = await service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  assert.equal(first.status, 'submission_unknown');
  assert.equal(second.status, 'submission_unknown');
  assert.equal(submitCalls, 1);
});

test('已有任务 ID 恢复后只查询，并立即持久化真实逐字稿', async () => {
  const storage = new MemoryStorage();
  seedSubmitted(storage);
  let submitCalls = 0;
  const service = new TaskService({
    storage,
    client: {
      async submit() { submitCalls += 1; },
      async fetchTask(taskId) {
        assert.equal(taskId, 'task-123');
        return { output: { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://result.example/json' }] } };
      },
      async downloadTranscript() {
        return { transcripts: [{ sentences: [{ begin_time: 0, end_time: 1000, text: '真实句子。' }] }] };
      },
    },
  });
  const task = await service.resume(NOTE_A);
  assert.equal(task.status, 'completed');
  assert.equal(submitCalls, 0);
  assert.match(task.result.markdown, /\[00:00\] 真实句子。/);
  assert.equal(storage.data[STORAGE_KEY].tasks[NOTE_A].result.markdown, task.result.markdown);
  assert.equal(task.media, null);
});

test('完成缓存和跨笔记隔离避免重复提交及错复制', async () => {
  const storage = new MemoryStorage();
  seedSubmitted(storage);
  let submitCalls = 0;
  const service = new TaskService({
    storage,
    client: {
      async submit() { submitCalls += 1; },
      async fetchTask() {
        return { output: { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://result.example/json' }] } };
      },
      async downloadTranscript() { return { transcripts: [{ sentences: [{ text: '缓存文本' }] }] }; },
    },
  });
  await service.resume(NOTE_A);
  const cached = await service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
  assert.equal(cached.status, 'completed');
  assert.match(cached.result.markdown, /缓存文本/);
  assert.equal(submitCalls, 0);
  assert.equal(await service.get(NOTE_B), null);
});

test('查询网络失败保留任务 ID，不转成重新提交', async () => {
  const storage = new MemoryStorage();
  seedSubmitted(storage);
  const service = new TaskService({
    storage,
    client: { async fetchTask() { throw new Error('offline'); } },
  });
  const task = await service.resume(NOTE_A);
  assert.equal(task.taskId, 'task-123');
  assert.equal(task.status, 'submitted');
  assert.match(task.lastQueryError, /offline/);
});

test('成功结果缓存仅保留最近 20 条', async () => {
  const storage = new MemoryStorage();
  const tasks = {};
  const completedOrder = [];
  for (let index = 0; index < 20; index += 1) {
    const id = index.toString(16).padStart(24, '0');
    tasks[id] = { noteId: id, status: 'completed', result: { markdown: `旧结果 ${index}` } };
    completedOrder.push(id);
  }
  tasks[NOTE_A] = {
    noteId: NOTE_A, status: 'submitted', taskId: 'new-task', media: media(), metadata: metadata(),
  };
  storage.data[STORAGE_KEY] = { tasks, completedOrder };
  const service = new TaskService({
    storage,
    client: {
      async fetchTask() {
        return { output: { task_status: 'SUCCEEDED', results: [{ transcription_url: 'https://result.example/json' }] } };
      },
      async downloadTranscript() { return { transcripts: [{ sentences: [{ text: '新结果' }] }] }; },
    },
  });
  await service.resume(NOTE_A);
  const saved = storage.data[STORAGE_KEY];
  assert.equal(saved.completedOrder.length, 20);
  assert.equal(saved.completedOrder[0], NOTE_A);
  assert.equal(saved.tasks['000000000000000000000019'], undefined);
  assert.equal(saved.tasks[NOTE_A].status, 'completed');
});

test('服务拒绝的提交可在修正配置后重试，服务端故障保持待确认', async () => {
  for (const status of [401, 403, 500]) {
    let calls = 0;
    const client = new DashScopeClient({
      apiKey: 'test',
      fetchImpl: async () => ++calls === 1 ? new Response('', { status }) :
        Response.json({ output: { task_id: 'accepted' } }),
    });
    const service = new TaskService({ storage: new MemoryStorage(), client });
    const request = { noteId: NOTE_A, media: media(), metadata: metadata() };
    const first = await service.start(request);
    assert.equal(first.status, status === 500 ? 'submission_unknown' : 'failed');
    const second = await service.start(request);
    assert.equal(second.taskId, status === 500 ? null : 'accepted');
    assert.equal(calls, status === 500 ? 1 : 2);
  }
});

test('升级后可恢复旧准备状态和明确的鉴权拒绝记录', async () => {
  for (const legacy of [{ status: 'preparing' },
    { status: 'submission_unknown', error: 'DASHSCOPE_SUBMIT_HTTP_401: denied' }]) {
    const storage = new MemoryStorage();
    storage.data[STORAGE_KEY] = { tasks: { [NOTE_A]: legacy }, completedOrder: [] };
    const service = new TaskService({ storage, client: { async submit() { return 'accepted'; } } });
    assert.equal((await service.get(NOTE_A)).status, 'failed');
    const task = await service.start({ noteId: NOTE_A, media: media(), metadata: metadata() });
    assert.equal(task.taskId, 'accepted');
  }
});

test('过期的恢复确认不能解除新任务的保护', async () => {
  const storage = new MemoryStorage();
  storage.data[STORAGE_KEY] = { tasks: { [NOTE_A]: { status: 'submission_unknown', createdAt: 2 } } };
  const service = new TaskService({ storage, client: {} });
  await assert.rejects(service.reset(NOTE_A, 1), /TASK_CHANGED/);
  assert.ok(await service.get(NOTE_A));
  await service.reset(NOTE_A, 2);
  assert.equal(await service.get(NOTE_A), null);
});

test('带转义冒号的抖音分享文案可提取短链', () => {
  assert.equal(extractShareUrl(String.raw`网感剪辑 https\://v.douyin.com/uumqzQQvXM0/ 复制此链接`),
    'https://v.douyin.com/uumqzQQvXM0/');
});

test('本地录音上传后使用同一任务恢复文稿，重复点击只提交一次', async () => {
  const file = new File(['offline'], '录音.wav', { type: 'audio/wav' });
  let submissions = 0;
  const client = new DashScopeClient({ apiKey: 'offline', fetchImpl: async (url, options = {}) => {
    if (url.includes('/uploads?')) return Response.json({data: {
      upload_host: 'https://offline.oss-cn-beijing.aliyuncs.com',
      upload_dir: 'dashscope-instant/account/today', max_file_size_mb: 100,
      signature: 'sig', policy: 'policy', oss_access_key_id: 'id',
      x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true',
    }});
    if (url.includes('offline.oss-')) {
      assert.equal(options.headers, undefined);
      assert.equal([...options.body.keys()].at(-1), 'file');
      assert.equal(await options.body.get('file').text(), 'offline');
      return new Response('');
    }
    if (url.endsWith('/transcription')) {
      submissions++;
      assert.equal(options.headers['X-DashScope-OssResourceResolve'], 'enable');
      assert.match(JSON.parse(options.body).input.file_urls[0], /^oss:\/\/dashscope-instant\//);
      return Response.json({output:{task_id:'local-job'}});
    }
    if (url.endsWith('/tasks/local-job')) return Response.json({output:{task_status:'SUCCEEDED',results:[{transcription_url:'https://example.org/transcript'}]}});
    assert.equal(url, 'https://example.org/transcript');
    return Response.json({transcripts:[{sentences:[{begin_time:0,end_time:1000,text:'离线样本'}]}]});
  }});
  const noteId = 'local:' + 'a'.repeat(64);
  const url = await client.uploadFile(file);
  const payload = {noteId, media:{noteId,url,sizeBytes:file.size,contentType:file.type,durationSeconds:1}, metadata:{title:file.name,source:'本地音视频'}};
  const storage = new MemoryStorage();
  await new TaskService({storage,client}).start(payload);
  const restored = new TaskService({storage,client});
  const result = await restored.start(payload);
  assert.equal(result.status,'completed');
  assert.match(result.result.markdown,/离线样本/);
  assert.equal(submissions,1);
});

test('配置刷新创建新服务时，进行中的上传与收费提交仍然只执行一次', async () => {
  let beginUpload;
  const uploading = new Promise(resolve => { beginUpload = resolve; });
  let finishUpload;
  const gate = new Promise(resolve => { finishUpload = resolve; });
  let uploads = 0;
  let submissions = 0;
  const dependencies = {
    queue: { tail: Promise.resolve() },
    storage: new MemoryStorage(),
    client: {
      async uploadFile() { uploads++; beginUpload(); await gate; return 'oss://fixture'; },
      async submit() { submissions++; return 'task-1'; },
      async fetchTask() { return { output: { task_status: 'PENDING' } }; },
    },
  };
  const request = { noteId: NOTE_A, file: new Blob(['audio']), media: media(), metadata: metadata() };
  const first = new TaskService(dependencies).start(request);
  await uploading;
  const second = new TaskService(dependencies).start(request);
  finishUpload();
  await Promise.all([first, second]);
  assert.deepEqual([uploads, submissions], [1, 1]);
});
