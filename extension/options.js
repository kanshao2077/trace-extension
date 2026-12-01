(function () {
  'use strict';

  const CONFIG_KEY = 'xhsTranscriptConfigV1';
  const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1';
  const PRICE_PER_SECOND = 0.00008;
  const apiKeyInput = document.querySelector('#api-key');
  const baseUrlInput = document.querySelector('#base-url');
  const status = document.querySelector('#status');
  const dataStatus = document.querySelector('#data-status');
  const dataSummary = document.querySelector('#data-summary');
  const transcriptList = document.querySelector('#transcript-list');

  function show(message) {
    status.textContent = message;
  }

  function formatDuration(seconds) {
    const rounded = Math.round(Number(seconds) || 0);
    if (rounded < 60) return `${rounded} 秒`;
    const minutes = Math.floor(rounded / 60);
    return `${minutes} 分 ${rounded % 60} 秒`;
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.appendChild(textarea);
      textarea.select();
      let copied = false;
      try { copied = document.execCommand('copy') === true; } catch (fallbackError) {}
      textarea.remove();
      return copied;
    }
  }

  function exportMarkdown(task) {
    const blob = new Blob([task.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${String(task.title || '口播逐字稿').replace(/[\\/:*?"<>|]/g, '-').slice(0, 80)}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function renderTranscripts(tasks) {
    transcriptList.replaceChildren();
    if (!tasks.length) {
      const empty = document.createElement('p');
      empty.className = 'empty-state';
      empty.textContent = '还没有文稿。提取成功后，会在这里看到全文。';
      transcriptList.appendChild(empty);
      return;
    }
    tasks.forEach(task => {
      const item = document.createElement('article');
      item.className = 'transcript-item';
      const disclosure = document.createElement('button');
      disclosure.type = 'button';
      disclosure.className = 'transcript-disclosure';
      disclosure.setAttribute('aria-expanded', 'false');

      const title = document.createElement('span');
      title.className = 'transcript-title';
      title.textContent = task.title || '未命名文稿';
      const meta = document.createElement('span');
      meta.className = 'transcript-meta';
      meta.textContent = [task.source, formatDuration(task.durationSeconds)].filter(Boolean).join(' · ');
      const marker = document.createElement('span');
      marker.className = 'transcript-marker';
      marker.textContent = '→';
      disclosure.append(title, meta, marker);

      const detail = document.createElement('div');
      detail.className = 'transcript-detail';
      detail.hidden = true;
      const fullText = document.createElement('pre');
      fullText.className = 'transcript-full-text';
      fullText.textContent = task.markdown;
      const actions = document.createElement('div');
      actions.className = 'transcript-actions';
      const copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'text-button';
      copyButton.textContent = '复制全文';
      copyButton.addEventListener('click', async () => {
        const copied = await copyText(task.markdown);
        show(copied ? '已复制全文' : '复制失败，请使用导出');
      });
      const exportButton = document.createElement('button');
      exportButton.type = 'button';
      exportButton.className = 'text-button';
      exportButton.textContent = '导出 Markdown';
      exportButton.addEventListener('click', () => {
        exportMarkdown(task);
        show('已导出文稿');
      });
      actions.append(copyButton, exportButton);
      detail.append(fullText, actions);
      disclosure.addEventListener('click', () => {
        const open = detail.hidden;
        detail.hidden = !open;
        disclosure.setAttribute('aria-expanded', String(open));
        item.classList.toggle('open', open);
      });
      item.append(disclosure, detail);
      transcriptList.appendChild(item);
    });
  }

  async function loadData() {
    const [statsResponse, recentResponse] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'XHS_GET_STATS' }),
      chrome.runtime.sendMessage({ type: 'XHS_GET_RECENT' }),
    ]);
    if (!statsResponse || !statsResponse.ok) throw new Error(statsResponse && statsResponse.error || '统计读取失败');
    const stats = statsResponse.stats;
    const estimated = Number(stats.durationSeconds || 0) * PRICE_PER_SECOND;
    dataSummary.textContent = `${stats.completedCount} 条 · ${formatDuration(stats.durationSeconds)} · 估算 ¥${estimated.toFixed(4)}`;
    if (!recentResponse || !recentResponse.ok) throw new Error(recentResponse && recentResponse.error || '文稿读取失败');
    dataStatus.hidden = true;
    renderTranscripts(recentResponse.recent || []);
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
      show('服务地址需使用有效的 HTTPS 地址');
      return;
    }
    await chrome.storage.local.set({ [CONFIG_KEY]: { apiKey, baseUrl } });
    const response = await chrome.runtime.sendMessage({ type: 'XHS_CONFIG_UPDATED' });
    show(response && response.ok ? '已保存。首次提取时会自动检查是否可用。' : '已保存，但后台未刷新，请重新打开扩展。');
  });

  document.querySelector('#clear').addEventListener('click', async () => {
    if (!window.confirm('确定清空本扩展保存的全部文稿吗？删除后再次提取同一内容会重新计费。')) return;
    const response = await chrome.runtime.sendMessage({ type: 'XHS_CLEAR_COMPLETED' });
    if (response && response.ok) {
      show('已清空本地文稿');
      await loadData();
    } else {
      show('清空失败，请稍后重试');
    }
  });

  async function loadConfig() {
    const stored = await chrome.storage.local.get(CONFIG_KEY);
    const config = stored[CONFIG_KEY] || {};
    apiKeyInput.value = config.apiKey || '';
    baseUrlInput.value = config.baseUrl || DEFAULT_BASE_URL;
  }

  loadConfig().catch(() => show('读取配置失败，请重新打开此页面'));
  loadData().catch(error => {
    dataSummary.textContent = '暂时无法读取';
    dataStatus.textContent = `文稿读取失败：${String(error && error.message || error || '未知错误')}`;
    dataStatus.hidden = false;
    transcriptList.replaceChildren();
  });
})();
