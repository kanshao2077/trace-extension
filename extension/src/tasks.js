(function (root, factory) {
  const api = factory(root.XhsTranscript, root.XhsMedia);
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./transcript.js'), require('./xhs.js'));
  }
  root.XhsTasks = api;
})(globalThis, function (transcriptApi, mediaApi) {
  'use strict';

  const STORAGE_KEY = 'xhsTranscriptTasksV1';
  const MAX_COMPLETED = 20;

  class MemoryStorage {
    constructor(initial = {}) {
      this.data = structuredClone(initial);
    }
    async get(key) {
      return { [key]: structuredClone(this.data[key]) };
    }
    async set(values) {
      Object.assign(this.data, structuredClone(values));
    }
  }

  class ChromeStorage {
    constructor(area) {
      if (!area) throw new Error('CHROME_STORAGE_REQUIRED');
      this.area = area;
    }
    get(key) {
      return this.area.get(key);
    }
    set(values) {
      return this.area.set(values);
    }
  }

  function errorMessage(error) {
    return String(error && error.message || error || 'UNKNOWN_ERROR').slice(0, 300);
  }

  class TaskService {
    constructor({ storage, client, queue = { tail: Promise.resolve() }, now = () => Date.now() }) {
      if (!storage || !client) throw new Error('STORAGE_AND_CLIENT_REQUIRED');
      this.storage = storage;
      this.client = client;
      this.now = now;
      this.queue = queue;
    }

    _exclusive(operation) {
      const result = this.queue.tail.then(operation, operation);
      this.queue.tail = result.catch(() => {});
      return result;
    }

    async _read() {
      const stored = (await this.storage.get(STORAGE_KEY))[STORAGE_KEY];
      if (!stored || !stored.tasks) return { tasks: {}, completedOrder: [] };
      for (const task of Object.values(stored.tasks)) {
        // Older releases persisted preparing before making any network request.
        if (task.status === 'preparing' || (task.status === 'submission_unknown' &&
            /^DASHSCOPE_SUBMIT_HTTP_(401|403):/.test(task.error))) {
          task.status = 'failed';
        }
      }
      return stored;
    }

    async _write(state) {
      await this.storage.set({ [STORAGE_KEY]: state });
    }

    _touch(task, status) {
      task.status = status;
      task.updatedAt = this.now();
      return task;
    }

    async get(noteId) {
      const state = await this._read();
      return state.tasks[noteId] || null;
    }

    async activeNoteIds() {
      const state = await this._read();
      return Object.values(state.tasks)
        .filter(task => task.taskId && ['submitted', 'processing'].includes(task.status))
        .map(task => task.noteId);
    }

    async getStats() {
      const state = await this._read();
      const tasks = Object.values(state.tasks);
      const completed = tasks.filter(task => task.status === 'completed');
      const durationSeconds = completed.reduce((total, task) => {
        const duration = task.metadata && task.metadata.durationSeconds;
        return Number.isFinite(duration) && duration > 0 ? total + duration : total;
      }, 0);
      return {
        completedCount: completed.length,
        activeCount: tasks.filter(task => task.taskId && ['submitted', 'processing'].includes(task.status)).length,
        attentionCount: tasks.filter(task => task.status === 'submission_unknown').length,
        durationSeconds,
        retainedLimit: MAX_COMPLETED,
      };
    }

    async getRecent() {
      const state = await this._read();
      return (state.completedOrder || []).slice(0, MAX_COMPLETED).map(noteId => {
        const task = state.tasks[noteId];
        if (!task || task.status !== 'completed' || !task.result || !task.result.markdown) return null;
        return {
          noteId: task.noteId,
          title: task.metadata && task.metadata.title || '未命名文稿',
          author: task.metadata && task.metadata.author || '',
          source: task.metadata && task.metadata.source || '',
          durationSeconds: task.metadata && task.metadata.durationSeconds || null,
          savedAt: task.result.savedAt || task.updatedAt,
          markdown: task.result.markdown,
        };
      }).filter(Boolean);
    }

    start(request) {
      const noteId = request && request.noteId;
      if (!noteId) throw new Error('NOTE_ID_MISSING');
      return this._exclusive(async () => {
        const state = await this._read();
        const existing = state.tasks[noteId];
        if (existing && existing.status !== 'failed') {
          if (existing.taskId && ['submitted', 'processing'].includes(existing.status)) {
            return this._queryExisting(state, existing);
          }
          return existing;
        }

        if (!request.media || request.media.noteId !== noteId) {
          throw new Error('REQUEST_NOTE_ID_MISMATCH');
        }
        mediaApi.validateMediaForSubmission(request.media);
        // Upload is reversible and does not create an ASR job. Persist the submission
        // guard only after upload succeeds, before the billable call.
        const inputUrl = request.file ? await this.client.uploadFile(request.file) : request.media.url;
        const timestamp = this.now();
        const task = {
          noteId,
          status: 'submission_unknown',
          taskId: null,
          media: request.media,
          metadata: request.metadata || {},
          result: null,
          error: null,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        state.tasks[noteId] = task;
        await this._write(state);
        try {
          task.taskId = await this.client.submit(inputUrl);
          this._touch(task, 'submitted');
          task.error = null;
        } catch (error) {
          task.error = errorMessage(error);
          if (error.submissionRejected) this._touch(task, 'failed');
        }
        await this._write(state);
        return task;
      });
    }

    resume(noteId) {
      return this._exclusive(async () => {
        const state = await this._read();
        const task = state.tasks[noteId];
        if (!task) throw new Error('TASK_NOT_FOUND');
        if (task.taskId && ['submitted', 'processing'].includes(task.status)) {
          return this._queryExisting(state, task);
        }
        return task;
      });
    }

    async _queryExisting(state, task) {
      try {
        const payload = await this.client.fetchTask(task.taskId);
        const output = payload.output || {};
        const remoteStatus = output.task_status;
        if (remoteStatus === 'PENDING') this._touch(task, 'submitted');
        if (remoteStatus === 'RUNNING') this._touch(task, 'processing');
        if (remoteStatus === 'FAILED') {
          this._touch(task, 'failed');
          task.error = String(output.message || 'DASHSCOPE_TASK_FAILED').slice(0, 300);
        }
        if (remoteStatus === 'SUCCEEDED') {
          const result = output.results && output.results[0];
          if (!result || !result.transcription_url) throw new Error('TRANSCRIPTION_URL_MISSING');
          const raw = await this.client.downloadTranscript(result.transcription_url);
          const sentences = transcriptApi.parseTranscriptionResult(raw);
          const markdown = transcriptApi.buildMarkdown({
            title: task.metadata.title,
            author: task.metadata.author,
            sourceLabel: task.metadata.source,
            sourceUrl: task.metadata.sourceUrl || task.media.sourceUrl,
            durationSeconds: task.metadata.durationSeconds ?? task.media.durationSeconds,
            sentences,
          });
          task.result = { sentences, markdown, savedAt: this.now() };
          task.media = null;
          task.error = null;
          this._touch(task, 'completed');
          state.completedOrder = [task.noteId, ...(state.completedOrder || []).filter(id => id !== task.noteId)];
          this._pruneCompleted(state);
        }
        task.lastQueryError = null;
      } catch (error) {
        task.lastQueryError = errorMessage(error);
        task.updatedAt = this.now();
      }
      await this._write(state);
      return task;
    }

    _pruneCompleted(state) {
      const order = state.completedOrder || [];
      order.slice(MAX_COMPLETED).forEach(noteId => {
        if (state.tasks[noteId] && state.tasks[noteId].status === 'completed') delete state.tasks[noteId];
      });
      state.completedOrder = order.slice(0, MAX_COMPLETED);
    }

    reset(noteId, createdAt) {
      return this._exclusive(async () => {
        const state = await this._read();
        const task = state.tasks[noteId];
        if (!task) return null;
        if (task.status !== 'submission_unknown' || task.createdAt !== createdAt) {
          throw new Error('TASK_CHANGED');
        }
        delete state.tasks[noteId];
        await this._write(state);
        return null;
      });
    }

    clearCompleted() {
      return this._exclusive(async () => {
        const state = await this._read();
        (state.completedOrder || []).forEach(noteId => delete state.tasks[noteId]);
        state.completedOrder = [];
        await this._write(state);
      });
    }
  }

  return { TaskService, MemoryStorage, ChromeStorage, STORAGE_KEY, MAX_COMPLETED };
});
