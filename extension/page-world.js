(function () {
  'use strict';

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.source !== 'xhs-transcript-content' || message.type !== 'EXTRACT_CURRENT_NOTE') return;
    const noteId = XhsMedia.parseXhsNoteId(location.href);
    if (message.noteId !== noteId || message.requestId === undefined) return;
    try {
      const result = XhsMedia.extractCurrentNoteFromState({
        pageUrl: location.href,
        state: window.__INITIAL_STATE__,
        activeVideo: document.querySelector('video'),
      });
      window.postMessage({
        source: 'xhs-transcript-page', type: 'CURRENT_NOTE_MEDIA', requestId: message.requestId,
        noteId, ok: true, result,
      }, location.origin);
    } catch (error) {
      window.postMessage({
        source: 'xhs-transcript-page', type: 'CURRENT_NOTE_MEDIA', requestId: message.requestId,
        noteId, ok: false, error: String(error.message || error),
      }, location.origin);
    }
  });
})();
