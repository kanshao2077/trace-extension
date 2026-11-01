(function () {
  'use strict';

  const PRICE_PER_SECOND = 0.00008;
  const cost = document.querySelector('#cost');
  const completed = document.querySelector('#completed');
  const duration = document.querySelector('#duration');
  const retained = document.querySelector('#retained');
  const taskNote = document.querySelector('#task-note');
  const actionNote = document.querySelector('#action-note');
  const recentSection = document.querySelector('#recent-section');
  const recentList = document.querySelector('#recent-list');
  const recentCount = document.querySelector('#recent-count');

  function formatDuration(seconds) {
    const rounded = Math.round(Number(seconds) || 0);
    if (rounded < 60) return `${rounded} 秒`;
    const minutes = Math.floor(rounded / 60);
    const remainder = rounded % 60;
    if (minutes < 60) return `${minutes} 分 ${remainder} 秒`;
    return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
  }

  function formatSavedAt(timestamp) {
    const date = new Date(timestamp);
    if (!Number.isFinite(date.getTime())) return '';
    const pad = value => String(value).padStart(2, '0');
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  function setText(element, value) {
    if (element.textContent === value) return;
    element.textContent = value;
    element.animate([
      { opacity: 0.5 },
      { opacity: 1 },
    ], { duration: 180, easing: 'ease-out' });
  }

  function showAction(message) {
    actionNote.textContent = message;
    actionNote.hidden = false;
  }

  async function copyText(markdown) {
    try {
      await navigator.clipboard.writeText(markdown);
      return true;
    } catch (error) {
      const textarea = document.createElement('textarea');
      textarea.value = markdown;
      textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.appendChild(textarea);
      textarea.select();
      let copied = false;
      try { copied = document.execCommand('copy') === true; } catch (fallbackError) {}
      textarea.remove();
      return copied;
    }
  }

  function downloadMarkdown(task) {
    const blob = new Blob([task.markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const safeTitle = String(task.title || '口播逐字稿').replace(/[\\/:*?"<>|]/g, '-').slice(0, 80);
    link.href = url;
    link.download = `${safeTitle}.md`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showAction(`已导出《${task.title}》`);
  }

  function renderRecent(tasks) {
    recentList.replaceChildren();
    recentSection.hidden = tasks.length === 0;
    recentCount.textContent = `${tasks.length} 条`;
    tasks.forEach(task => {
      const row = document.createElement('li');
      row.className = 'recent-row';
      const disclosure = document.createElement('button');
      disclosure.type = 'button';
      disclosure.className = 'recent-disclosure';
      disclosure.setAttribute('aria-expanded', 'false');
      disclosure.title = task.title;

      const title = document.createElement('span');
      title.className = 'recent-title';
      title.textContent = task.title;
      const length = document.createElement('span');
      length.className = 'recent-duration numbers';
      length.textContent = formatDuration(task.durationSeconds);
      const marker = document.createElement('span');
      marker.className = 'recent-marker';
      marker.setAttribute('aria-hidden', 'true');
      marker.textContent = '+';
      disclosure.append(title, length, marker);

      const detail = document.createElement('div');
      detail.className = 'recent-detail';
      detail.hidden = true;
      const byline = document.createElement('p');
      byline.className = 'recent-byline';
      byline.textContent = [task.author, formatSavedAt(task.savedAt)].filter(Boolean).join(' · ');
      const actions = document.createElement('div');
      actions.className = 'recent-actions';
      const copyButton = document.createElement('button');
      copyButton.type = 'button';
      copyButton.className = 'text-button';
      copyButton.textContent = '复制';
      copyButton.addEventListener('click', async () => {
        copyButton.disabled = true;
        const copied = await copyText(task.markdown);
        copyButton.disabled = false;
        showAction(copied ? `已复制《${task.title}》` : '复制失败，请改用导出。');
      });
      const exportButton = document.createElement('button');
      exportButton.type = 'button';
      exportButton.className = 'text-button';
      exportButton.textContent = '导出 Markdown';
      exportButton.addEventListener('click', () => downloadMarkdown(task));
      actions.append(copyButton, exportButton);
      detail.append(byline, actions);

      disclosure.addEventListener('click', () => {
        const open = detail.hidden;
        detail.hidden = !open;
        row.classList.toggle('open', open);
        disclosure.setAttribute('aria-expanded', String(open));
      });
      row.append(disclosure, detail);
      recentList.appendChild(row);
    });
  }

  async function load() {
    const [statsResponse, recentResponse] = await Promise.all([
      chrome.runtime.sendMessage({ type: 'XHS_GET_STATS' }),
      chrome.runtime.sendMessage({ type: 'XHS_GET_RECENT' }),
    ]);
    if (!statsResponse || !statsResponse.ok) throw new Error(statsResponse && statsResponse.error || 'STATS_UNAVAILABLE');
    if (!recentResponse || !recentResponse.ok) throw new Error(recentResponse && recentResponse.error || 'RECENT_UNAVAILABLE');
    const stats = statsResponse.stats;
    const estimated = stats.durationSeconds * PRICE_PER_SECOND;
    setText(cost, `¥${estimated.toFixed(4)}`);
    setText(completed, `${stats.completedCount} 条`);
    setText(duration, formatDuration(stats.durationSeconds));
    retained.textContent = String(stats.retainedLimit);
    renderRecent(recentResponse.recent || []);
    if (stats.attentionCount > 0) {
      taskNote.textContent = `${stats.attentionCount} 条提交待确认，已阻止自动重试。`;
      taskNote.hidden = false;
    } else if (stats.activeCount > 0) {
      taskNote.textContent = `${stats.activeCount} 条正在识别，结果保存在本地。`;
      taskNote.hidden = false;
    } else {
      taskNote.hidden = true;
    }
  }

  document.querySelector('#settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  load().catch(() => {
    setText(cost, '¥—');
    setText(completed, '—');
    setText(duration, '—');
    recentSection.hidden = true;
    taskNote.textContent = '本地记录读取失败，请重新打开此页面。';
    taskNote.hidden = false;
  });
})();
