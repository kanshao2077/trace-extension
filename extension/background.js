importScripts('src/xhs.js', 'src/transcript.js', 'src/dashscope.js', 'src/tasks.js');

const CONFIG_KEY = 'xhsTranscriptConfigV1';
const DEFAULT_BASE_URL = 'https://llm-4fdncsm9k3ajk6ev.cn-beijing.maas.aliyuncs.com/api/v1';
const pollTimers = new Map();
const pollCounts = new Map();
const taskTabs = new Map();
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

async function handleMessage(message, sender) {
  if (message.type === 'XHS_CONFIG_UPDATED') {
    servicePromise = null;
    return { updated: true };
  }
  if (message.type === 'XHS_START') {
    const stored = await chrome.storage.local.get(CONFIG_KEY);
    const config = stored[CONFIG_KEY] || {};
    if (!XhsDashScope.checkLocalApiKey(config.apiKey).configured) {
      throw new Error('API_KEY_NOT_CONFIGURED');
    }
    const service = await getService();
    const noteId = message.payload.noteId;
    if (sender.tab && sender.tab.id) taskTabs.set(noteId, sender.tab.id);
    const task = await service.start(message.payload);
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
