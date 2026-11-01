(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsViewState = api;
})(globalThis, function () {
  'use strict';

  function canSafelyRetry(task) {
    if (!task) return false;
    if (task.status === 'failed') return true;
    return task.status === 'submission_unknown' && !task.taskId && (
      task.error === 'API_KEY_NOT_CONFIGURED' || /Illegal invocation/.test(task.error || '')
    );
  }

  function viewForTask(task, { copied = false } = {}) {
    if (!task) return { label: '复制口播', disabled: false, busy: false };
    const views = {
      preparing: { label: '获取视频…', disabled: true, busy: true },
      submission_unknown: { label: '提交待确认', disabled: true, busy: false },
      submitted: { label: '正在识别…', disabled: true, busy: true },
      processing: { label: '正在识别…', disabled: true, busy: true },
      failed: { label: '提取失败 · 重试', disabled: false, busy: false },
    };
    if (task.status === 'completed') {
      return { label: copied ? '已复制 ✓' : '点击复制', disabled: false, busy: false };
    }
    if (task.status === 'submission_unknown' && canSafelyRetry(task)) {
      return {
        label: task.error === 'API_KEY_NOT_CONFIGURED' ? '设置 Key 后重试' : '提交失败 · 重试',
        disabled: false,
        busy: false,
      };
    }
    return views[task.status] || { label: '复制口播', disabled: false, busy: false };
  }

  return { viewForTask, canSafelyRetry };
});
