importScripts('src/xhs.js', 'src/sites.js', 'src/transcript.js', 'src/dashscope.js', 'src/tasks.js');

const CONFIG_KEY = 'xhsTranscriptConfigV1';
const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1';
const pollTimers = new Map();
const pollCounts = new Map();
const taskTabs = new Map();
const linkStarts = new Map();
let servicePromise = null;

function alarmName(noteId) {
  return `xhs-transcript-poll:${noteId}`;
}

function publicTask(task) {
  if (!task) return null;
  const { media, ...safeTask } = task;
  return safeTask;
}

async function createService() {
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  const config = stored[CONFIG_KEY] || {};
  const client = XhsDashScope.checkLocalApiKey(config.apiKey).configured
    ? new XhsDashScope.DashScopeClient({
      apiKey: config.apiKey,
      baseUrl: config.baseUrl || DEFAULT_BASE_URL,
      fetchImpl: globalThis.fetch.bind(globalThis),
    })
    : {
      async submit() { throw new Error('API_KEY_NOT_CONFIGURED'); },
      async fetchTask() { throw new Error('API_KEY_NOT_CONFIGURED'); },
    };
  return new XhsTasks.TaskService({
    storage: new XhsTasks.ChromeStorage(chrome.storage.local),
    client,
  });
}

function getService() {
  if (!servicePromise) {
    servicePromise = createService().catch(error => {
      servicePromise = null;
      throw error;
    });
  }
  return servicePromise;
}

async function requireConfiguredApiKey() {
  const stored = await chrome.storage.local.get(CONFIG_KEY);
  const config = stored[CONFIG_KEY] || {};
  if (!XhsDashScope.checkLocalApiKey(config.apiKey).configured) {
    throw new Error('API_KEY_NOT_CONFIGURED');
  }
}

async function withProbedMedia(payload) {
  const media = { ...(payload && payload.media) };
  if (!Number.isFinite(media.sizeBytes) || media.sizeBytes <= 0) {
    const probed = await XhsMedia.probeMedia(globalThis.fetch.bind(globalThis), media.url);
    media.contentType = media.contentType || probed.contentType;
    media.sizeBytes = probed.sizeBytes;
  }
  return { ...payload, media };
}

async function notifyTab(noteId, task) {
  const tabId = taskTabs.get(noteId);
  if (!tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'XHS_TASK_UPDATED', task: publicTask(task) });
  } catch (error) {
    if (!/Receiving end does not exist|Could not establish connection/i.test(error.message)) throw error;
  }
}

function stopPolling(noteId) {
  clearTimeout(pollTimers.get(noteId));
  pollTimers.delete(noteId);
  pollCounts.delete(noteId);
  chrome.alarms.clear(alarmName(noteId));
}

function schedulePolling(noteId) {
  chrome.alarms.create(alarmName(noteId), { delayInMinutes: 1, periodInMinutes: 1 });
  if (pollTimers.has(noteId)) return;
  const count = pollCounts.get(noteId) || 0;
  if (count >= 20) return;
  pollTimers.set(noteId, setTimeout(() => pollOnce(noteId), 3000));
}

async function pollOnce(noteId) {
  clearTimeout(pollTimers.get(noteId));
  pollTimers.delete(noteId);
  try {
    const service = await getService();
    const task = await service.resume(noteId);
    await notifyTab(noteId, task);
    if (['submitted', 'processing'].includes(task.status)) {
      pollCounts.set(noteId, (pollCounts.get(noteId) || 0) + 1);
      schedulePolling(noteId);
    } else {
      stopPolling(noteId);
    }
    return task;
  } catch (error) {
    stopPolling(noteId);
    return null;
  }
}

function supportedShortLinkHost(hostname) {
  return /(^|\.)(xhslink\.com|douyin\.com|xyzfm\.link)$/i.test(hostname);
}

async function resolveShareUrl(value) {
  const extracted = XhsSites.extractShareUrl(value);
  if (!extracted) throw new Error('LINK_NOT_FOUND');
  if (XhsSites.detectSite(extracted)) return extracted;
  let hostname = '';
  try {
    hostname = new URL(extracted).hostname;
  } catch (error) {
    throw new Error('LINK_URL_INVALID');
  }
  if (!supportedShortLinkHost(hostname)) throw new Error('UNSUPPORTED_SHARE_LINK');
  const response = await globalThis.fetch.bind(globalThis)(extracted, { redirect: 'follow' });
  if (!response.ok) throw new Error(`LINK_RESOLVE_HTTP_${response.status}`);
  if (!XhsSites.detectSite(response.url)) throw new Error('UNSUPPORTED_SHARE_LINK');
  return response.url;
}

async function extractXiaoyuzhouFromPage(pageUrl) {
  const response = await globalThis.fetch.bind(globalThis)(pageUrl);
  if (!response.ok) throw new Error(`LINK_PAGE_HTTP_${response.status}`);
  return XhsSites.extractXiaoyuzhouHtml(await response.text(), pageUrl);
}

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function extractFromTemporaryTab(pageUrl, noteId) {
  const tab = await chrome.tabs.create({ url: pageUrl, active: false });
  if (!tab || !tab.id) throw new Error('LINK_TAB_CREATE_FAILED');
  try {
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await wait(1200);
      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'XHS_EXTRACT_LINK_MEDIA',
          noteId,
        });
        if (response && response.ok && response.result) return response.result;
      } catch (error) {}
    }
    throw new Error('LINK_MEDIA_NOT_READY');
  } finally {
    try { await chrome.tabs.remove(tab.id); } catch (error) {}
  }
}

async function performLinkStart(value) {
  const pageUrl = await resolveShareUrl(value);
  const identity = XhsSites.detectSite(pageUrl);
  if (!identity) throw new Error('UNSUPPORTED_SHARE_LINK');
  const service = await getService();
  const existing = await service.get(identity.itemId);
  if (existing && existing.status !== 'failed') {
    if (existing.taskId && ['submitted', 'processing'].includes(existing.status)) {
      schedulePolling(identity.itemId);
    }
    return existing;
  }
  if (existing && existing.status === 'failed') await service.reset(identity.itemId);

  let extracted;
  if (identity.site === 'xiaoyuzhou') {
    try {
      extracted = await extractXiaoyuzhouFromPage(pageUrl);
    } catch (error) {
      extracted = await extractFromTemporaryTab(pageUrl, identity.itemId);
    }
  } else {
    extracted = await extractFromTemporaryTab(pageUrl, identity.itemId);
  }
  const payload = await withProbedMedia({
    noteId: identity.itemId,
    media: extracted.media,
    metadata: extracted.metadata,
  });
  const task = await service.start(payload);
  if (['submitted', 'processing'].includes(task.status)) schedulePolling(identity.itemId);
  if (['completed', 'failed'].includes(task.status)) stopPolling(identity.itemId);
  return task;
}

function startFromLink(value) {
  const key = XhsSites.extractShareUrl(value) || String(value || '').trim();
  if (!key) throw new Error('LINK_NOT_FOUND');
  if (linkStarts.has(key)) return linkStarts.get(key);
  const promise = performLinkStart(value).finally(() => linkStarts.delete(key));
  linkStarts.set(key, promise);
  return promise;
}

async function handleMessage(message, sender) {
  if (message.type === 'XHS_CONFIG_UPDATED') {
    servicePromise = null;
    return { updated: true };
  }
  if (message.type === 'XHS_START_FROM_URL') {
    await requireConfiguredApiKey();
    const task = await startFromLink(message.url);
    return { task: publicTask(task) };
  }
  if (message.type === 'XHS_START') {
    await requireConfiguredApiKey();
    const service = await getService();
    const noteId = message.payload.noteId;
    const payload = await withProbedMedia(message.payload);
    if (sender.tab && sender.tab.id) taskTabs.set(noteId, sender.tab.id);
    const task = await service.start(payload);
    if (['submitted', 'processing'].includes(task.status)) schedulePolling(noteId);
    if (['completed', 'failed'].includes(task.status)) stopPolling(noteId);
    await notifyTab(noteId, task);
    return { task: publicTask(task) };
  }
  const service = await getService();
  if (message.type === 'XHS_GET_STATS') {
    return { stats: await service.getStats() };
  }
  if (message.type === 'XHS_GET_RECENT') {
    return { recent: await service.getRecent() };
  }
  if (message.type === 'XHS_GET_TASK') {
    if (sender.tab && sender.tab.id) taskTabs.set(message.noteId, sender.tab.id);
    return { task: publicTask(await service.get(message.noteId)) };
  }
  if (message.type === 'XHS_RESET_TASK') {
    stopPolling(message.noteId);
    return { task: publicTask(await service.reset(message.noteId)) };
  }
  if (message.type === 'XHS_CLEAR_COMPLETED') {
    await service.clearCompleted();
    return { cleared: true };
  }
  throw new Error('UNKNOWN_MESSAGE');
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  handleMessage(message, sender)
    .then(result => sendResponse({ ok: true, ...result }))
    .catch(error => sendResponse({ ok: false, error: String(error.message || error) }));
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name.startsWith('xhs-transcript-poll:')) {
    pollOnce(alarm.name.slice('xhs-transcript-poll:'.length));
  }
});

async function restoreActiveTasks() {
  const service = await getService();
  const noteIds = await service.activeNoteIds();
  noteIds.forEach(noteId => chrome.alarms.create(alarmName(noteId), { delayInMinutes: 1, periodInMinutes: 1 }));
}

chrome.runtime.onInstalled.addListener(restoreActiveTasks);
chrome.runtime.onStartup.addListener(restoreActiveTasks);
chrome.action.onClicked.addListener(tab => {
  if (tab.id) chrome.tabs.sendMessage(tab.id, { type: 'XHS_TOOLBAR_START' }).catch(() => {});
});
