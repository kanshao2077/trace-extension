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
    if (action === 'DASHSCOPE_SUBMIT' && [401, 403].includes(response.status)) {
      const error = new Error(`${action}_HTTP_${response.status}: access denied`);
      error.submissionRejected = true;
      throw error;
    }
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

    async uploadFile(file) {
      const response = await this.fetchImpl(this.baseUrl + '/uploads?action=getPolicy&model=paraformer-v2', {
        headers: { Authorization: 'Bearer ' + this.apiKey },
      });
      const policy = (await responseJson(response, 'UPLOAD_POLICY')).data;
      if (!policy || !/^https:\/\/[a-z0-9.-]+\.aliyuncs\.com\/?$/i.test(policy.upload_host) ||
          !policy.upload_dir?.startsWith('dashscope-instant/')) throw new Error('上传凭证无效。');
      if (file.size > Number(policy.max_file_size_mb) * 1024 * 1024) throw new Error('文件超过当前账户的临时上传限制。');
      const suffix = file.name.split('.').pop().toLowerCase();
      const key = policy.upload_dir + '/' + crypto.randomUUID() + '.' + suffix;
      const form = new FormData();
      const fields = { OSSAccessKeyId: policy.oss_access_key_id, Signature: policy.signature,
        policy: policy.policy, 'x-oss-object-acl': policy.x_oss_object_acl,
        'x-oss-forbid-overwrite': policy.x_oss_forbid_overwrite, key, success_action_status: '200' };
      for (const [name, value] of Object.entries(fields)) form.append(name, value);
      form.append('file', file, key.split('/').pop());
      const upload = await this.fetchImpl(policy.upload_host, { method: 'POST', body: form, redirect: 'error' });
      if (!upload.ok) throw new Error('文件上传失败（HTTP ' + upload.status + '）');
      return 'oss://' + key;
    }

    async submit(mediaUrl) {
      const response = await this.fetchImpl(`${this.baseUrl}/services/audio/asr/transcription`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
          'X-DashScope-Async': 'enable',
          ...(mediaUrl.startsWith('oss://') ? { 'X-DashScope-OssResourceResolve': 'enable' } : {}),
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
