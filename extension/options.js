(function () {
  'use strict';

  const CONFIG_KEY = 'xhsTranscriptConfigV1';
  const DEFAULT_BASE_URL = 'https://llm-4fdncsm9k3ajk6ev.cn-beijing.maas.aliyuncs.com/api/v1';
  const apiKeyInput = document.querySelector('#api-key');
  const baseUrlInput = document.querySelector('#base-url');
  const status = document.querySelector('#status');

  function show(message) {
    status.textContent = message;
    status.animate([
      { opacity: 0.45, transform: 'translateY(2px)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 180, easing: 'ease-out' });
  }

  async function load() {
    const stored = await chrome.storage.local.get(CONFIG_KEY);
    const config = stored[CONFIG_KEY] || {};
    apiKeyInput.value = config.apiKey || '';
    baseUrlInput.value = config.baseUrl || DEFAULT_BASE_URL;
  }

  document.querySelector('#save').addEventListener('click', async () => {
    const apiKey = apiKeyInput.value.trim();
    const baseUrl = baseUrlInput.value.trim().replace(/\/$/, '');
    if (!XhsDashScope.checkLocalApiKey(apiKey).configured) {
      show('请先填写 API Key');
      return;
    }
    try {
      const url = new URL(baseUrl);
      if (url.protocol !== 'https:') throw new Error('HTTPS_REQUIRED');
    } catch (error) {
      show('服务地址需使用有效 HTTPS 地址');
      return;
    }
    await chrome.storage.local.set({ [CONFIG_KEY]: { apiKey, baseUrl } });
    const response = await chrome.runtime.sendMessage({ type: 'XHS_CONFIG_UPDATED' });
    show(response && response.ok ? '已保存；未进行联网验证' : '已保存；后台配置刷新失败');
  });

  document.querySelector('#clear').addEventListener('click', async () => {
    if (!window.confirm('仅清理已完成的逐字稿缓存。后续再次使用会重新转写并产生费用，继续吗？')) return;
    const response = await chrome.runtime.sendMessage({ type: 'XHS_CLEAR_COMPLETED' });
    show(response && response.ok ? '已清理成功缓存' : '清理失败，请稍后重试');
  });

  load().catch(() => show('读取本地配置失败'));
})();
