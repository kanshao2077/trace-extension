(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const configKey = 'xhsTranscriptConfigV1';
  const defaultUrl = 'https://dashscope.aliyuncs.com/api/v1';
  const show = text => { $('status').textContent = text; };
  const dataNote = text => { $('data-status').textContent = text; };

  function closeEditor() {
    $('api-key').value = '';
    $('key-form').hidden = true;
    $('edit').hidden = false;
    $('edit').focus();
  }

  async function saveConfig(patch) {
    const current = (await chrome.storage.local.get(configKey))[configKey] || {};
    const config = { ...current, ...patch };
    await chrome.storage.local.set({ [configKey]: config });
    $('mask').textContent = config.apiKey ? '••••••••' : '未设置';
    const response = await chrome.runtime.sendMessage({ type: 'XHS_CONFIG_UPDATED' }).catch(() => null);
    show(response?.ok ? '已保存' : '已保存，但后台未刷新，请重新打开扩展。');
  }

  $('edit').addEventListener('click', () => {
    $('key-form').hidden = false;
    $('edit').hidden = true;
    show('');
    $('api-key').focus();
  });
  $('cancel').addEventListener('click', closeEditor);
  $('key-form').addEventListener('submit', async event => {
    event.preventDefault();
    const apiKey = $('api-key').value.trim();
    if (!XhsDashScope.checkLocalApiKey(apiKey).configured) return show('请填写有效的 API Key。');
    try { await saveConfig({ apiKey }); closeEditor(); }
    catch { show('密钥保存失败，请重试。'); }
  });
  $('url-form').addEventListener('submit', async event => {
    event.preventDefault();
    const baseUrl = $('base-url').value.trim().replace(/\/$/, '');
    try {
      if (new URL(baseUrl).protocol !== 'https:') throw new Error();
    } catch { return show('服务地址需使用有效的 HTTPS 地址。'); }
    try { await saveConfig({ baseUrl }); }
    catch { show('服务地址保存失败，请重试。'); }
  });

  $('auto-copy').addEventListener('change', async () => {
    const input = $('auto-copy');
    input.disabled = true;
    try { await chrome.storage.local.set({ traceAutoCopy: input.checked }); }
    catch { input.checked = !input.checked; show('自动复制偏好保存失败。'); }
    finally { input.disabled = false; }
  });

  async function refreshStats() {
    const response = await chrome.runtime.sendMessage({ type: 'XHS_GET_STATS' });
    if (!response?.ok) throw new Error('统计读取失败');
    const { completedCount, durationSeconds } = response.stats;
    $('count').textContent = String(completedCount).padStart(2, '0');
    $('duration').textContent = TraceUI.formatDuration(durationSeconds);
    $('cost').textContent = '¥' + (durationSeconds * 0.00008).toFixed(4);
  }

  $('export').addEventListener('click', async () => {
    try {
      const response = await chrome.runtime.sendMessage({ type: 'XHS_GET_RECENT' });
      if (!response?.ok) throw new Error();
      if (!response.recent.length) return dataNote('还没有可导出的文稿。');
      TraceUI.exportMarkdown({ title: '言迹文稿档案', markdown: response.recent.map(task => task.markdown).join('\n\n---\n\n') });
      dataNote('已开始导出。记录仅保存在本地，请保管好备份。');
    } catch { dataNote('文稿导出失败，请重试。'); }
  });
  $('clear').addEventListener('click', async () => {
    if (!window.confirm('文稿仅保存在本地。请先导出备份。确定清空所有已完成文稿？再次提取可能重新计费。')) return;
    try {
      const response = await chrome.runtime.sendMessage({ type: 'XHS_CLEAR_COMPLETED' });
      if (!response?.ok) throw new Error();
    } catch { return dataNote('清空失败，请重试。'); }
    dataNote('已清空本地文稿。');
    await refreshStats().catch(() => dataNote('已清空文稿，统计暂时无法读取。'));
  });

  chrome.storage.local.get([configKey, 'traceAutoCopy']).then(stored => {
    const config = stored[configKey] || {};
    $('mask').textContent = config.apiKey ? '••••••••' : '未设置';
    $('base-url').value = config.baseUrl || defaultUrl;
    $('auto-copy').checked = stored.traceAutoCopy !== false;
    $('auto-copy').disabled = $('edit').disabled = false;
  }).catch(() => show('配置读取失败，请重新打开设置页。'));
  refreshStats().catch(() => dataNote('统计暂时无法读取。'));
})();
