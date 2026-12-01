(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsViewState = api;
})(globalThis, function () {
  'use strict';

  function taskError(task) {
    return String(task && (task.error || task.lastQueryError) || '');
  }

  function canSafelyRetry(task) {
    if (!task) return false;
    if (task.status === 'failed') return true;
    return task.status === 'submission_unknown' && !task.taskId && (
      task.error === 'API_KEY_NOT_CONFIGURED' ||
      /Illegal invocation/.test(taskError(task)) ||
      /DASHSCOPE_SUBMIT_HTTP_(400|401|403|404)/.test(taskError(task))
    );
  }

  function describeTaskError(task) {
    if (!task || task.status === 'completed') return '';
    const error = taskError(task);
    if (task.status === 'submission_unknown' && !canSafelyRetry(task)) {
      return '无法确认识别服务是否收到任务。为避免重复扣费，已停止自动重试。';
    }
    if (error === 'API_KEY_NOT_CONFIGURED') {
      return '尚未配置 DashScope API Key。请在扩展设置中保存 Key，再点击重试。';
    }
    if (/DASHSCOPE_SUBMIT_HTTP_(401|403)/.test(error)) {
      return '识别服务拒绝了 API Key。请检查扩展设置中的 Key，再点击重试。';
    }
    if (/DASHSCOPE_SUBMIT_HTTP_404/.test(error)) {
      return '识别服务地址未找到。请检查扩展设置中的服务地址，再点击重试。';
    }
    if (/DASHSCOPE_SUBMIT_HTTP_400/.test(error)) {
      return '识别服务未接受当前视频。服务已明确拒绝，没有创建任务，可安全重试。';
    }
    if (/Illegal invocation/.test(error)) {
      return '扩展后台未能发起网络请求，上次请求未发出。点击即可安全重试。';
    }
    if (/AMBIGUOUS_CURRENT_NOTE_MEDIA|ACTIVE_VIDEO_NOT_BOUND/.test(error)) {
      return '没有准确锁定当前笔记的视频。请等待视频加载或刷新页面后重试。';
    }
    if (/MEDIA_EXTRACTION_TIMEOUT/.test(error)) {
      return '读取当前视频超时。请等待视频加载完成后重试。';
    }
    if (/MEDIA_(?:TYPE_UNSUPPORTED|DURATION_UNKNOWN|SIZE_UNKNOWN)|CURRENT_(?:NOTE_NOT_VIDEO|PAGE_MEDIA_NOT_FOUND)|UNSUPPORTED_PAGE/.test(error)) {
      return '当前页面没有可提交的音视频媒体，已停止操作。';
    }
    if (/DASHSCOPE_QUERY/.test(error)) {
      return '识别结果暂时查询失败。已有任务 ID，恢复时只查询，不会重新提交。';
    }
    if (/EXTENSION_CONTEXT_INVALIDATED|Extension context invalidated/i.test(error)) {
      return '扩展已更新。请刷新当前页面，再点击“复制口播”。';
    }
    if (/Failed to fetch|network|timeout/i.test(error)) {
      return '网络连接异常。请检查网络后重试；如果提交结果未知，扩展不会自动重试。';
    }
    if (task.status === 'failed') return '本次提取没有完成。点击重试；若持续失败，请检查扩展设置。';
    return '';
  }

  function viewForTask(task, { copied = false } = {}) {
    if (!task) return { label: '复制口播', disabled: false, busy: false, detail: '' };
    if (task.status === 'completed') {
      return { label: copied ? '已复制 ✓' : '点击复制', disabled: false, busy: false, detail: '' };
    }
    let view;
    if (task.status === 'submission_unknown' && canSafelyRetry(task)) {
      const error = taskError(task);
      let label = '提交失败 · 重试';
      if (error === 'API_KEY_NOT_CONFIGURED') label = '设置 Key 后重试';
      if (/DASHSCOPE_SUBMIT_HTTP_(401|403)/.test(error)) label = 'Key 被拒绝 · 重试';
      if (/DASHSCOPE_SUBMIT_HTTP_404/.test(error)) label = '服务地址异常 · 重试';
      view = { label, disabled: false, busy: false };
    } else {
      const error = taskError(task);
      const extensionReloaded = /EXTENSION_CONTEXT_INVALIDATED|Extension context invalidated/i.test(error);
      let failureLabel = '提取失败 · 重试';
      const mediaFailure = /MEDIA_|CURRENT_|ACTIVE_VIDEO|AMBIGUOUS|UNSUPPORTED_PAGE/.test(error);
      if (mediaFailure) failureLabel = '媒体读取失败 · 重试';
      if (!mediaFailure && /Failed to fetch|network|timeout/i.test(error)) failureLabel = '网络异常 · 重试';
      if (extensionReloaded) failureLabel = '请刷新页面';
      const views = {
        preparing: { label: '获取媒体…', disabled: true, busy: true },
        submission_unknown: { label: '提交待确认', disabled: true, busy: false },
        submitted: { label: '正在识别…', disabled: true, busy: true },
        processing: { label: '正在识别…', disabled: true, busy: true },
        failed: { label: failureLabel, disabled: extensionReloaded, busy: false },
      };
      view = views[task.status] || { label: '复制口播', disabled: false, busy: false };
    }
    return { ...view, detail: describeTaskError(task) };
  }

  return { viewForTask, canSafelyRetry, describeTaskError };
});
