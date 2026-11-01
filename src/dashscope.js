(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsDashScope = api;
})(globalThis, function () {
  'use strict';

  function checkLocalApiKey(apiKey) {
    const configured = typeof apiKey === 'string' && apiKey.trim().length > 0;
    return { configured, remotelyVerified: false };
  }

  async function responseJson(response, action) {
    const text = await response.text();
    if (!response.ok) throw new Error(`${action}_HTTP_${response.status}: ${text.slice(0, 300)}`);
    try {
      return JSON.parse(text);
    } catch (error) {
      throw new Error(`${action}_INVALID_JSON`);
    }
  }

  class DashScopeClient {
    constructor({ apiKey, fetchImpl, baseUrl = 'https://dashscope.aliyuncs.com/api/v1' }) {
      if (!checkLocalApiKey(apiKey).configured) throw new Error('API_KEY_NOT_CONFIGURED');
      if (typeof fetchImpl !== 'function') throw new Error('FETCH_REQUIRED');
      this.apiKey = apiKey.trim();
      this.fetchImpl = fetchImpl;
      this.baseUrl = baseUrl.replace(/\/$/, '');
    }

    async submit(mediaUrl) {
      const response = await this.fetchImpl(`${this.baseUrl}/services/audio/asr/transcription`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'X-DashScope-Async': 'enable',
        },
        body: JSON.stringify({
          model: 'paraformer-v2',
          input: { file_urls: [mediaUrl] },
          parameters: { language_hints: ['zh', 'en'] },
        }),
      });
      const data = await responseJson(response, 'DASHSCOPE_SUBMIT');
      const taskId = data.output && data.output.task_id;
      if (!taskId) throw new Error('DASHSCOPE_TASK_ID_MISSING');
      return taskId;
    }

    async fetchTask(taskId) {
      const response = await this.fetchImpl(`${this.baseUrl}/tasks/${encodeURIComponent(taskId)}`, {
        headers: { Authorization: `Bearer ${this.apiKey}` },
      });
      return responseJson(response, 'DASHSCOPE_QUERY');
    }

    async downloadTranscript(url) {
      const response = await this.fetchImpl(url);
      return responseJson(response, 'DASHSCOPE_RESULT');
    }
  }

  return { DashScopeClient, checkLocalApiKey };
});
