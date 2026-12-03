(async function () {
  'use strict';
  const transcriptList = document.querySelector('#transcript-list');
  const show = text => { document.querySelector('#status').textContent = text; };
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
      meta.textContent = [task.source, TraceUI.formatDuration(task.durationSeconds)].filter(Boolean).join(' · ');
      disclosure.append(title, meta);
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
        const copied = await TraceUI.copyText(task.markdown);
        show(copied ? '已复制全文' : '复制失败，请使用导出');
      });
      const exportButton = document.createElement('button');
      exportButton.type = 'button';
      exportButton.className = 'text-button';
      exportButton.textContent = '导出 Markdown';
      exportButton.addEventListener('click', () => {
        TraceUI.exportMarkdown(task);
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
      if (location.hash.slice(1) === encodeURIComponent(task.noteId)) {
        disclosure.click();
        disclosure.focus();
      }
    });
  }

  try {
    const response = await chrome.runtime.sendMessage({ type: 'XHS_GET_RECENT' });
    if (!response?.ok) throw new Error(response?.error || '后台无响应');
    document.querySelector('#count').textContent = String(response.recent.length).padStart(2, '0');
    renderTranscripts(response.recent);
  } catch (error) { show('文稿读取失败：' + error.message); }
})();
