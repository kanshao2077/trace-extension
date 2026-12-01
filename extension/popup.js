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
  const linkForm = document.querySelector('#link-form');
  const shareInput = document.querySelector('#share-input');
  const linkSubmit = document.querySelector('#link-submit');
  const linkNote = document.querySelector('#link-note');
  let watchedTaskId = '';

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

  function setLinkNote(message) {
    linkNote.textContent = message || '';
    linkNote.hidden = !message;
  }

  function setBusy(busy, label) {
    linkSubmit.disabled = busy;
    shareInput.disabled = busy;
    setText(linkSubmit, label || (busy ? '正在提取…' : '提取原文'));
  }

  function describeLinkError(error) {
    const message = String(error && error.message || error || '');
    if (/API_KEY_NOT_CONFIGURED/.test(message)) return '还没有配置 API Key，请先在下方“设置与连接”中保存。';
    if (/LINK_NOT_FOUND|LINK_URL_INVALID/.test(message)) return '没有找到有效链接，请粘贴包含 http 或 https 的分享文案。';
    if (/UNSUPPORTED_SHARE_LINK|UNSUPPORTED_PAGE/.test(message)) return '目前只支持小红书、抖音和小宇宙链接。';
    if (/LINK_MEDIA_NOT_READY/.test(message)) return '链接已打开，但没有读到媒体。请确认能正常播放、已登录，或稍后重试。';
    if (/MEDIA_DURATION_UNKNOWN|CURRENT_PAGE_MEDIA_NOT_FOUND/.test(message)) return '媒体还没有加载完成，请先让页面能正常播放后重试。';
    if (/MEDIA_PROBE_HTTP_403|LINK_PAGE_HTTP_403|LINK_RESOLVE_HTTP_403/.test(message)) return '平台拒绝了媒体读取，可能需要登录或换一个公开链接。';
    if (/MEDIA_SIZE_UNKNOWN|MEDIA_TYPE_UNSUPPORTED/.test(message)) return '没有读到可提交的音视频文件，请检查链接是否有效。';
    if (/network|Failed to fetch|timeout/i.test(message)) return '网络连接异常，请稍后重试。';
    return '这次没有提取成功。请检查链接、登录状态与 API Key 后重试。';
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
      byline.textContent = [task.source, task.author, formatSavedAt(task.savedAt)].filter(Boolean).join(' · ');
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

  function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

  async function completeTask(task) {
    const markdown = task.result && task.result.markdown;
    if (!markdown) throw new Error('NO_SPEECH_TRANSCRIPT');
    const copied = await copyText(markdown);
    setLinkNote(copied ? '已提取并自动复制原文。' : '已提取完成，可在下方最近逐字稿中复制。');
    if (copied) showAction('已复制完整 Markdown 文稿');
    shareInput.value = '';
    await load();
    setBusy(false);
  }

  async function watchTask(noteId) {
    watchedTaskId = noteId;
    try {
      for (let attempt = 0; attempt < 120; attempt += 1) {
        if (watchedTaskId !== noteId) return;
        setLinkNote('正在识别原文，可关闭窗口，后台会继续。');
        await delay(2500);
        const response = await chrome.runtime.sendMessage({ type: 'XHS_GET_TASK', noteId });
        if (!response || !response.ok) throw new Error(response && response.error || 'TASK_QUERY_FAILED');
        const task = response.task;
        if (!task) throw new Error('TASK_NOT_FOUND');
        if (task.status === 'completed') {
          await completeTask(task);
          return;
        }
        if (task.status === 'submission_unknown') {
          setLinkNote('提交结果待确认。为避免重复扣费，已停止自动重试。');
          setBusy(false);
          return;
        }
        if (task.status === 'failed') {
          setLinkNote(describeLinkError(task.error || task.lastQueryError));
          setBusy(false);
          return;
        }
      }
      setLinkNote('仍在识别。完成后可在最近逐字稿中查看。');
      setBusy(false);
    } catch (error) {
      setLinkNote(describeLinkError(error));
      setBusy(false);
    }
  }

  async function submitLink() {
    if (linkSubmit.disabled) return;
    const value = shareInput.value.trim();
    setBusy(true, '解析链接…');
    setLinkNote('正在解析媒体地址…');
    try {
      const response = await chrome.runtime.sendMessage({ type: 'XHS_START_FROM_URL', url: value });
      if (!response || !response.ok) throw new Error(response && response.error || 'LINK_START_FAILED');
      const task = response.task;
      if (!task || !task.noteId) throw new Error('TASK_NOT_CREATED');
      watchedTaskId = task.noteId;
      if (task.status === 'completed') {
        await completeTask(task);
        return;
      }
      if (task.status === 'failed') {
        setLinkNote(describeLinkError(task.error));
        setBusy(false);
        return;
      }
      if (task.status === 'submission_unknown') {
        setLinkNote('提交结果待确认。为避免重复扣费，已停止自动重试。');
        setBusy(false);
        return;
      }
      setBusy(true, '正在识别…');
      watchTask(task.noteId);
    } catch (error) {
      setLinkNote(describeLinkError(error));
      setBusy(false);
    }
  }

  linkForm.addEventListener('submit', event => {
    event.preventDefault();
    submitLink();
  });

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
