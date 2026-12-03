'use strict';

const el = id => document.getElementById(id);
const say = text => { el('status').textContent = text; };
const limit = 100 * 1024 * 1024;
let selection;
let previewUrl;
let generation = 0;

function selectFile(file) {
  generation++;
  selection = null;
  el('submit').disabled = true;
  const preview = el('preview');
  preview.onloadedmetadata = preview.onerror = null;
  preview.removeAttribute('src');
  preview.hidden = true;
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  if (!file) return;
  if (!file.size || file.size > limit || !/\.(mp3|m4a|mp4|wav|aac|flac|ogg)$/i.test(file.name)) {
    say('请选择 100 MB 以内的受支持音视频文件。');
    return;
  }
  function ready(duration) {
    if (!Number.isFinite(duration) || duration <= 0 || duration > 43200) {
      say('文件时长无法读取或超过 12 小时，请选择其他文件。');
      return;
    }
    selection = { file, duration };
    el('submit').disabled = false;
    say(file.name + ' · ' + Math.ceil(duration) + ' 秒，确认后可提交。');
  }
  preview.onloadedmetadata = () => ready(preview.duration);
  preview.onerror = () => { say('浏览器无法读取该文件，请改用 MP3、WAV 或 MP4。'); };
  previewUrl = URL.createObjectURL(file);
  preview.src = previewUrl;
  preview.hidden = false;
}

el('file').onchange = () => selectFile(el('file').files[0]);

async function message(type, data) {
  const result = await chrome.runtime.sendMessage({ type, ...data });
  if (!result?.ok) throw new Error(result?.error || '后台连接失败');
  return result.task;
}

el('submit').onclick = async () => {
  if (!selection || el('submit').disabled) return;
  const { file, duration } = selection;
  const version = ++generation;
  el('submit').disabled = el('file').disabled = true;
  try {
    const config = (await chrome.storage.local.get('xhsTranscriptConfigV1')).xhsTranscriptConfigV1;
    if (!config?.apiKey) throw new Error('请先在设置页保存 DashScope API Key。');
    say('正在检查已有任务…');
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
    const noteId = 'local:' + Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
    let task = await message('XHS_GET_TASK', { noteId });
    if (task?.status === 'submission_unknown') {
      if (!confirm('上次提交结果不明。请先核对账单。确认要重新提交并承担可能的重复费用吗？')) return;
      await message('XHS_RESET_TASK', { noteId, createdAt: task.createdAt });
      task = null;
    }
    if (!task || task.status === 'failed') {
      say('正在上传文件，请保持此页打开…');
      const client = new XhsDashScope.DashScopeClient({ ...config, fetchImpl: fetch.bind(globalThis) });
      const url = await client.uploadFile(file);
      task = await message('XHS_START', { payload: { noteId, media: { noteId, url,
        contentType: file.type || 'application/octet-stream', durationSeconds: duration, sizeBytes: file.size },
        metadata: { title: file.name, source: '本地音视频', durationSeconds: duration } } });
    }
    while (['submitted','processing'].includes(task?.status) && version === generation) {
      say('已提交，后台正在转写。可以关闭此页，完成后到“文稿档案”查看。');
      await new Promise(resolve => setTimeout(resolve, 4000));
      task = await message('XHS_GET_TASK', { noteId });
    }
    if (task?.status === 'completed') say('转写完成。打开“文稿档案”即可查看、复制或导出。');
    else say(task?.error || '提交结果待确认，请先核对账单。');
  } catch (e) { say('转写未完成：' + e.message); }
  finally { el('file').disabled = false; el('submit').disabled = !selection; }
};

const transferId = location.hash.slice(1);
if (/^[a-f0-9-]{36}$/i.test(transferId)) {
  const channel = new BroadcastChannel('trace-import-' + transferId);
  const timer = setTimeout(() => {
    channel.close();
    say('文件尚未传入，请在此页选择文件。');
  }, 15000);
  channel.onmessage = event => {
    if (!(event.data instanceof File)) return;
    clearTimeout(timer);
    selectFile(event.data);
    channel.postMessage('received');
    channel.close();
    history.replaceState(null, '', location.pathname);
  };
  channel.postMessage('ready');
}
