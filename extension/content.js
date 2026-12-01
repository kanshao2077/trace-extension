(function () {
  'use strict';

  let injectionPromise = null;
  const pendingExtractions = new Map();

  function currentIdentity() {
    return XhsSites.detectSite(location.href);
  }

  function injectScript(path) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = chrome.runtime.getURL(path);
      script.onload = () => { script.remove(); resolve(); };
      script.onerror = () => { script.remove(); reject(new Error('PAGE_SCRIPT_LOAD_FAILED')); };
      document.documentElement.appendChild(script);
    });
  }

  function ensurePageWorld() {
    if (!injectionPromise) {
      injectionPromise = injectScript('src/xhs.js')
        .then(() => injectScript('page-world.js'));
    }
    return injectionPromise;
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== 'xhs-transcript-page' || message.type !== 'CURRENT_NOTE_MEDIA') return;
    const pending = pendingExtractions.get(message.requestId);
    if (!pending || pending.noteId !== message.noteId) return;
    pendingExtractions.delete(message.requestId);
    clearTimeout(pending.timer);
    if (message.ok) pending.resolve(message.result);
    else pending.reject(new Error(message.error || 'CURRENT_NOTE_MEDIA_NOT_FOUND'));
  });

  async function extractCurrentNote(noteId) {
    await ensurePageWorld();
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingExtractions.delete(requestId);
        reject(new Error('MEDIA_EXTRACTION_TIMEOUT'));
      }, 10000);
      pendingExtractions.set(requestId, { noteId, resolve, reject, timer });
      window.postMessage({
        source: 'xhs-transcript-content', type: 'EXTRACT_CURRENT_NOTE', requestId, noteId,
      }, location.origin);
    });
  }

  async function extractCurrentItem(noteId) {
    const identity = currentIdentity();
    if (!identity || identity.itemId !== noteId) throw new Error('CURRENT_ITEM_NOT_IN_PAGE');
    if (identity.site === 'xhs') return extractCurrentNote(noteId);
    return XhsSites.extractCurrentMedia(document, location.href);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type !== 'XHS_EXTRACT_LINK_MEDIA') return;
    extractCurrentItem(message.noteId)
      .then(result => sendResponse({ ok: true, result }))
      .catch(error => sendResponse({ ok: false, error: String(error.message || error) }));
    return true;
  });
})();
