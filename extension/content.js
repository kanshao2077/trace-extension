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

  let detailCache;
  async function visibleDetail(id) {
    // Only reread the same-origin detail request the current page already made for this ID.
    const observed = performance.getEntriesByType('resource').map(entry => entry.name).reverse()
      .find(value => {
        let url;
        try { url = new URL(value); } catch { return false; }
        return url.origin === location.origin && url.pathname === '/aweme/v1/web/aweme/detail/' &&
          url.searchParams.get('aweme_id') === id;
      });
    if (!observed) return null;
    if (detailCache?.url === observed && detailCache.expires > Date.now()) return detailCache.info;
    detailCache = { url: observed, info: null, expires: Date.now() + 5000 };
    try {
      const response = await fetch(observed, { mode: 'same-origin', redirect: 'error', signal: AbortSignal.timeout(5000) });
      if (!response.ok || !response.headers.get('content-type')?.includes('json')) return null;
      const item = TraceDouyin.findItem(TraceDouyin.parseData(await response.text()), id);
      if (!item) return null;
      const info = { tracks: TraceDouyin.candidates(item, id, performance.getEntriesByType('resource').map(r => r.name)),
        title: String(item.desc || '').slice(0, 200), duration: Number(item.video.duration) / 1000 };
      if (info.tracks.length) detailCache = { url: observed, info, expires: Date.now() + 30000 };
      return info;
    } catch { return null; }
  }

  async function readDouyinTracks(identity) {
    const id = identity.itemId.slice(7);
    const nonce = crypto.randomUUID();
    let info = await new Promise(resolve => {
      const finish = value => {
        window.removeEventListener('message', listener);
        clearTimeout(timer);
        resolve(value);
      };
      const listener = event => {
        const m = event.data;
        if (event.source === window && event.origin === location.origin &&
            m?.type === 'TRACE_WORK_TRACKS' && m.nonce === nonce && m.id === id) finish(m);
      };
      const timer = setTimeout(() => finish(null), 700);
      window.addEventListener('message', listener);
      window.postMessage({ type: 'TRACE_READ_WORK', nonce, id }, location.origin);
    });
    if (!info?.tracks?.length) info = await visibleDetail(id);
    if (!info || currentIdentity()?.itemId !== identity.itemId) return null;
    const tracks = Array.isArray(info.tracks) ? info.tracks.filter(t =>
      TraceDouyin.allowedUrl(t?.url) && ['audio', 'video'].includes(t.kind)).slice(0, 8) : [];
    if (!tracks.length) return null;
    const players = [...document.querySelectorAll('video')];
    const player = players.find(v => !v.paused && !v.ended) || (players.length === 1 && players[0]);
    const durationSeconds = info.duration > 0 ? info.duration : player?.duration;
    if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
    const sourceUrl = location.href;
    return {
      tracks,
      metadata: { source: '抖音', title: info.title || document.title, sourceUrl, durationSeconds },
      media: { noteId: identity.itemId, sourceUrl, durationSeconds, url: tracks[0].url },
    };
  }

  async function extractCurrentItem(noteId) {
    const identity = currentIdentity();
    if (!identity || identity.itemId !== noteId) throw new Error('CURRENT_ITEM_NOT_IN_PAGE');
    if (identity.site === 'xhs') return extractCurrentNote(noteId);
    if (identity.site === 'douyin') {
      const identified = await readDouyinTracks(identity);
      if (currentIdentity()?.itemId !== noteId) throw new Error('CURRENT_ITEM_NOT_IN_PAGE');
      if (identified) return identified;
      const direct = XhsSites.extractCurrentMedia(document, location.href);
      if (TraceDouyin.allowedUrl(direct.media.url)) {
        direct.tracks = [{ url: direct.media.url, kind: 'video', size: 0 }];
        direct.playerFile = true;
      }
      return direct;
    }
    return XhsSites.extractCurrentMedia(document, location.href);
  }

  let transfer;
  let expiry;
  async function audioTransfer(message) {
    if (currentIdentity()?.itemId !== message.noteId) throw new Error('CURRENT_ITEM_NOT_IN_PAGE');
    if (message.type === 'TRACE_AUDIO_OPEN') {
      if (!TraceDouyin.allowedUrl(message.track?.url)) throw new Error('MEDIA_URL_INVALID');
      const response = await fetch(message.track.url, { credentials: 'omit', signal: AbortSignal.timeout(90000) });
      const file = await TraceDouyin.readFile(response, message.track, message.duration);
      const token = crypto.randomUUID();
      transfer = { token, file };
      clearTimeout(expiry);
      expiry = setTimeout(() => { transfer = null; }, 120000);
      return { token, size: file.size };
    }
    if (!transfer || transfer.token !== message.token) throw new Error('DOUYIN_TRANSFER_EXPIRED');
    if (message.type === 'TRACE_AUDIO_CLOSE') {
      transfer = null;
      clearTimeout(expiry);
      return {};
    }
    const start = message.offset;
    if (!Number.isSafeInteger(start) || start < 0 || start >= transfer.file.size) throw new Error('INVALID_OFFSET');
    const bytes = new Uint8Array(await transfer.file.slice(start, start + 512 * 1024).arrayBuffer());
    const parts = [];
    for (let i = 0; i < bytes.length; i += 16384) parts.push(String.fromCharCode(...bytes.subarray(i, i + 16384)));
    return { data: btoa(parts.join('')) };
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (['TRACE_AUDIO_OPEN', 'TRACE_AUDIO_READ', 'TRACE_AUDIO_CLOSE'].includes(message.type)) {
      audioTransfer(message).then(value => sendResponse({ ok: true, ...value }))
        .catch(e => sendResponse({ ok: false, error: e.message }));
      return true;
    }
    if (message.type !== 'XHS_EXTRACT_LINK_MEDIA') return;
    extractCurrentItem(message.noteId)
      .then(result => sendResponse({ ok: true, result }))
      .catch(error => sendResponse({ ok: false, error: String(error.message || error) }));
    return true;
  });
})();
