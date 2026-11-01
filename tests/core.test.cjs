const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseXhsNoteId,
  selectCurrentNoteMedia,
  validateMediaForSubmission,
  probeMedia,
} = require('../extension/src/xhs.js');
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
    ...metadata(), sentences: [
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
