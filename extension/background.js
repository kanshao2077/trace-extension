importScripts('src/xhs.js', 'src/sites.js', 'src/transcript.js', 'src/dashscope.js', 'src/tasks.js', 'src/douyin.js');

const CONFIG_KEY = 'xhsTranscriptConfigV1';
const DEFAULT_BASE_URL = 'https://dashscope.aliyuncs.com/api/v1';
const pollTimers = new Map();
const pollCounts = new Map();
const taskTabs = new Map();
const linkStarts = new Map();
const taskQueue = { tail: Promise.resolve() };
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
    queue: taskQueue,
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
    await notifyTab(noteId, task).catch(() => {});
    if (['submitted', 'processing'].includes(task.status)) {
      pollCounts.set(noteId, (pollCounts.get(noteId) || 0) + 1);
      schedulePolling(noteId);
    } else {
      stopPolling(noteId);
    }
    return task;
  } catch (error) {
    // Keep the durable alarm on transient query or storage failures.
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
  let response;
  try {
    response = await globalThis.fetch(extracted, { redirect: 'follow' });
  } catch {
    throw new Error('LINK_RESOLVE_NETWORK');
  }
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

async function downloadTrack(tabId, noteId, track, duration) {
  const send = message => chrome.tabs.sendMessage(tabId, { ...message, noteId });
  const opened = await send({ type: 'TRACE_AUDIO_OPEN', track, duration });
  if (!opened?.ok) {
    // The extension can also read public CDNs covered by its existing host permissions.
    // A platform refusal or an incomplete file is final for this candidate.
    if (opened?.error !== 'Failed to fetch') throw new Error(opened?.error || 'DOUYIN_DOWNLOAD_FAILED');
    const response = await fetch(track.url, { credentials: 'omit', signal: AbortSignal.timeout(90000) });
    return TraceDouyin.readFile(response, track, duration);
  }
  const { size, token } = opened;
  try {
    if (!Number.isSafeInteger(size) || size <= 0 || size > 100 * 1024 * 1024) throw new Error('MEDIA_TOO_LARGE');
    const chunks = [];
    for (let offset = 0; offset < size;) {
      const part = await send({ type: 'TRACE_AUDIO_READ', token, offset });
      if (!part?.ok) throw new Error(part?.error || 'DOUYIN_DOWNLOAD_FAILED');
      const bytes = Uint8Array.from(atob(part.data), c => c.charCodeAt(0));
      if (!bytes.length || bytes.length > size - offset) throw new Error('DOUYIN_INCOMPLETE_MEDIA');
      chunks.push(bytes);
      offset += bytes.length;
    }
    const audio = track.kind === 'audio';
    return new File(chunks, audio ? 'track.m4a' : 'work.mp4', { type: audio ? 'audio/mp4' : 'video/mp4' });
  } finally {
    await send({ type: 'TRACE_AUDIO_CLOSE', token }).catch(() => {});
  }
}

async function prepareDouyinFile(result, tabId, noteId) {
  if (result.media?.noteId !== noteId || XhsSites.detectSite(result.media.sourceUrl)?.itemId !== noteId) {
    throw new Error('CURRENT_ITEM_NOT_IN_PAGE');
  }
  let error = new Error('DOUYIN_INCOMPLETE_MEDIA');
  for (const track of result.tracks.slice(0, 8)) {
    if (!TraceDouyin.allowedUrl(track?.url)) continue;
    try {
      const file = await downloadTrack(tabId, noteId, track, result.media.durationSeconds);
      return { metadata: result.metadata, file, media: {
        ...result.media, url: track.url, sizeBytes: file.size, contentType: file.type,
      } };
    } catch (e) {
      // Large, directly playable files can still take the existing URL-only path.
      // Never send a rejected, incomplete or silent file as a fallback.
      if (result.playerFile && e.message === 'MEDIA_TOO_LARGE') {
        return { metadata: result.metadata, media: result.media };
      }
      error = e;
    }
  }
  throw error;
}

async function extractFromTemporaryTab(pageUrl, noteId, existingTab = null) {
  const tab = existingTab || await chrome.tabs.create({ url: pageUrl, active: false });
  if (!tab || !tab.id) throw new Error('LINK_TAB_CREATE_FAILED');
  try {
    let lastPlayerError = '';
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await wait(1200);
      if (noteId.startsWith('douyin:') && /验证码中间页/.test((await chrome.tabs.get(tab.id)).title || '')) {
        throw new Error('DOUYIN_VERIFICATION:' + noteId.slice(7));
      }
      let response;
      try {
        response = await chrome.tabs.sendMessage(tab.id, {
          type: 'XHS_EXTRACT_LINK_MEDIA',
          noteId,
        });
        lastPlayerError = response?.error || '';
      } catch {
        lastPlayerError = 'PLAYER_NOT_CONNECTED';
        if (existingTab && attempt >= 1) break;
      }
      if (response?.ok && response.result) {
        if (noteId.startsWith('douyin:') && response.result.tracks?.length) {
          return await prepareDouyinFile(response.result, tab.id, noteId);
        }
        return response.result;
      }
    }
    if (noteId.startsWith('douyin:') && lastPlayerError === 'DOUYIN_LOCAL_STREAM') {
      throw new Error('DOUYIN_LOCAL_STREAM');
    }
    if (existingTab && lastPlayerError === 'PLAYER_NOT_CONNECTED') throw new Error('DOUYIN_PAGE_RELOAD');
    if (noteId.startsWith('douyin:')) throw new Error('DOUYIN_PLAYER_NOT_READY:' + noteId.slice(7));
    throw new Error('LINK_MEDIA_NOT_READY');
  } finally {
    if (!existingTab) {
      try { await chrome.tabs.remove(tab.id); } catch (error) {}
    }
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

  let extracted;
  if (identity.site === 'xiaoyuzhou') {
    try {
      extracted = await extractXiaoyuzhouFromPage(pageUrl);
    } catch (error) {
      extracted = await extractFromTemporaryTab(pageUrl, identity.itemId);
    }
  } else if (identity.site === 'douyin') {
    const tabs = await chrome.tabs.query({ url: 'https://www.douyin.com/*', currentWindow: true });
    const matches = tabs.filter(tab => !tab.discarded && XhsSites.detectSite(tab.url)?.itemId === identity.itemId);
    const openTab = matches.find(tab => tab.active) || matches[0];
    try {
      extracted = await extractFromTemporaryTab(pageUrl, identity.itemId, openTab);
    } catch (error) {
      if (!openTab || error.message !== 'DOUYIN_PAGE_RELOAD') throw error;
      extracted = await extractFromTemporaryTab(pageUrl, identity.itemId);
    }
  } else {
    extracted = await extractFromTemporaryTab(pageUrl, identity.itemId);
  }
  const payload = await withProbedMedia({
    noteId: identity.itemId,
    file: extracted.file,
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

const JOB_PREFIX = 'trace-link-job:';
const runningJobs = new Map();

async function readJob(key) {
  return (await chrome.storage.local.get(key))[key];
}

async function runJob(key) {
  if (runningJobs.has(key)) return runningJobs.get(key);
  const operation = (async () => {
    const job = await readJob(key);
    if (!job || job.status !== 'extracting') {
      await chrome.alarms.clear(key);
      return;
    }
    let outcome;
    try {
      const task = await startFromLink(job.url);
      outcome = { noteId: task.noteId, status: 'tracked' };
    } catch (error) {
      outcome = { status: 'failed', error: String(error.message || error) };
    }
    await chrome.storage.local.set({ [key]: { ...job, ...outcome } });
    await chrome.alarms.clear(key);
  })().finally(() => runningJobs.delete(key));
  runningJobs.set(key, operation);
  return operation;
}

async function enqueueLink(value) {
  const url = XhsSites.extractShareUrl(value);
  if (!url) throw new Error('LINK_NOT_FOUND');
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url));
  const key = JOB_PREFIX + Array.from(new Uint8Array(bytes), x => x.toString(16).padStart(2,'0')).join('');
  const prior = await readJob(key);
  if (!prior || prior.status !== 'extracting') {
    const label = String(value).replace(url, '').trim().slice(0, 60) || new URL(url).hostname;
    await chrome.storage.local.set({ [key]: { url, label, status: 'extracting', createdAt: Date.now() } });
  }
  await chrome.alarms.create(key, { periodInMinutes: 1 });
  runJob(key).catch(() => {}); // The persisted alarm retries interrupted work.
  return { jobKey: key };
}

async function listPendingJobs(service) {
  const all = await chrome.storage.local.get(null);
  const records = Object.entries(all).filter(([key]) => key.startsWith(JOB_PREFIX))
    .sort((a,b) => b[1].createdAt - a[1].createdAt);
  const rows = [];
  for (const [key, job] of records) {
    const task = job.noteId && await service.get(job.noteId);
    const status = task?.status || job.status;
    if (status === 'completed' || status === 'tracked' || (status === 'failed' && rows.length >= 20)) {
      // Keep recent handoff records long enough for the submitting popup to read them.
      if (Date.now() - job.createdAt > 600000) await chrome.storage.local.remove(key);
      continue;
    }
    rows.push({ label: task?.metadata?.title || job.label, status, error: task?.error || job.error });
  }
  return rows;
}

async function handleMessage(message, sender) {
  if (message.type === 'XHS_CONFIG_UPDATED') {
    servicePromise = null;
    return { updated: true };
  }
  if (message.type === 'XHS_START_FROM_URL') {
    await requireConfiguredApiKey();
    if (message.persist) return enqueueLink(message.url);
    const task = await startFromLink(message.url);
    return { task: publicTask(task) };
  }
  if (message.type === 'XHS_START') {
    await requireConfiguredApiKey();
    const service = await getService();
    const noteId = message.payload.noteId;
    if (String(noteId).startsWith('local:') && sender.url !== chrome.runtime.getURL('import.html')) {
      throw new Error('LOCAL_FILE_PAGE_REQUIRED');
    }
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
    return { stats: await service.getStats(), jobs: await listPendingJobs(service) };
  }
  if (message.type === 'TRACE_GET_JOB' && String(message.key).startsWith(JOB_PREFIX)) {
    const job = await readJob(message.key);
    if (!job) throw new Error('TASK_NOT_FOUND');
    if (job.status === 'failed') throw new Error(job.error);
    return { task: job.noteId ? publicTask(await service.get(job.noteId)) : null };
  }
  if (message.type === 'XHS_GET_RECENT') {
    return { recent: await service.getRecent() };
  }
  if (message.type === 'XHS_GET_TASK') {
    if (sender.tab && sender.tab.id) taskTabs.set(message.noteId, sender.tab.id);
    return { task: publicTask(await service.get(message.noteId)) };
  }
  if (message.type === 'XHS_RESET_TASK') {
    return { task: publicTask(await service.reset(message.noteId, message.createdAt)) };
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
  if (alarm.name.startsWith(JOB_PREFIX)) runJob(alarm.name).catch(() => {});
  if (alarm.name.startsWith('xhs-transcript-poll:')) {
    pollOnce(alarm.name.slice('xhs-transcript-poll:'.length));
  }
});

async function restoreActiveTasks() {
  const service = await getService();
  const stored = await chrome.storage.local.get(null);
  for (const [key, job] of Object.entries(stored)) {
    if (key.startsWith(JOB_PREFIX) && job?.status === 'extracting') {
      await chrome.alarms.create(key, { periodInMinutes: 1 });
      runJob(key).catch(() => {});
    }
  }
  const noteIds = await service.activeNoteIds();
  noteIds.forEach(noteId => chrome.alarms.create(alarmName(noteId), { delayInMinutes: 1, periodInMinutes: 1 }));
}

chrome.runtime.onInstalled.addListener(restoreActiveTasks);
chrome.runtime.onStartup.addListener(restoreActiveTasks);
