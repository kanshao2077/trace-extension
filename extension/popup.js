(function () {
  'use strict';

  const PRICE_PER_SECOND = 0.00008;
  const cost = document.querySelector('#cost');
  const completed = document.querySelector('#completed');
  const duration = document.querySelector('#duration');
  const retained = document.querySelector('#retained');
  const taskNote = document.querySelector('#task-note');

  function formatDuration(seconds) {
    const rounded = Math.round(seconds);
    if (rounded < 60) return `${rounded} 秒`;
    const minutes = Math.floor(rounded / 60);
    const remainder = rounded % 60;
    if (minutes < 60) return `${minutes} 分 ${remainder} 秒`;
    return `${Math.floor(minutes / 60)} 时 ${minutes % 60} 分`;
  }

  function setText(element, value) {
    if (element.textContent === value) return;
    element.textContent = value;
    element.animate([
      { opacity: 0.5 },
      { opacity: 1 },
    ], { duration: 180, easing: 'ease-out' });
  }

  async function load() {
    const response = await chrome.runtime.sendMessage({ type: 'XHS_GET_STATS' });
    if (!response || !response.ok) throw new Error(response && response.error || 'STATS_UNAVAILABLE');
    const stats = response.stats;
    const estimated = stats.durationSeconds * PRICE_PER_SECOND;
    setText(cost, `¥${estimated.toFixed(4)}`);
    setText(completed, `${stats.completedCount} 条`);
    setText(duration, formatDuration(stats.durationSeconds));
    retained.textContent = String(stats.retainedLimit);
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
    taskNote.textContent = '本地记录读取失败，请重新打开此页面。';
    taskNote.hidden = false;
  });
})();
