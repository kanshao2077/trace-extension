const { existsSync, readFileSync, writeFileSync, renameSync } = require('node:fs');
const path = require('node:path');
const { DashScopeClient, checkLocalApiKey } = require('../extension/src/dashscope.js');
const { TaskService } = require('../extension/src/tasks.js');

const root = path.join(__dirname, '..');
const localPath = name => path.join(root, 'local', name);
const readJson = file => JSON.parse(readFileSync(file, 'utf8'));
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

class JsonStorage {
  constructor(file) {
    this.file = file;
    this.data = existsSync(file) ? readJson(file) : {};
  }
  async get(key) {
    return { [key]: this.data[key] };
  }
  async set(values) {
    Object.assign(this.data, values);
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(this.data, null, 2), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}

async function main() {
  const config = readJson(localPath('dashscope.json'));
  if (!checkLocalApiKey(config.apiKey).configured) throw new Error('API_KEY_NOT_CONFIGURED');
  const sample = readJson(localPath('media-sample.json'));
  const client = new DashScopeClient({
    apiKey: config.apiKey,
    fetchImpl: fetch,
    baseUrl: config.baseUrl,
  });
  const service = new TaskService({
    storage: new JsonStorage(localPath('poc-tasks.json')),
    client,
  });
  const startedAt = Date.now();
  let task = await service.start({
    noteId: sample.media.noteId,
    media: sample.media,
    metadata: sample.metadata,
  });
  console.log(JSON.stringify({ event: 'start_returned', status: task.status, hasTaskId: !!task.taskId }));

  if (['submission_unknown', 'failed'].includes(task.status)) {
    throw new Error(`ASR_NOT_SUBMITTED_SAFE_STOP: ${task.error || task.status}`);
  }

  let polls = 0;
  while (['submitted', 'processing'].includes(task.status) && polls < 40) {
    await sleep(3000);
    task = await service.resume(sample.media.noteId);
    polls += 1;
    console.log(JSON.stringify({ event: 'poll', polls, status: task.status, queryError: task.lastQueryError || null }));
  }

  if (task.status !== 'completed') {
    throw new Error(`ASR_NOT_COMPLETED_TASK_RETAINED: ${task.status}`);
  }

  const elapsedMs = Date.now() - startedAt;
  writeFileSync(localPath('real-poc-result.md'), task.result.markdown + '\n', { mode: 0o600 });
  writeFileSync(localPath('real-poc-report.json'), JSON.stringify({
    noteId: task.noteId,
    status: task.status,
    elapsedMs,
    polls,
    sentenceCount: task.result.sentences.length,
    characterCount: task.result.sentences.reduce((sum, item) => sum + item.text.length, 0),
    completedAt: new Date().toISOString(),
  }, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({
    event: 'completed',
    elapsedMs,
    polls,
    sentenceCount: task.result.sentences.length,
    resultFile: localPath('real-poc-result.md'),
  }));
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
