(function () {
  'use strict';

  let button = null;
  let floatingMount = null;
  let currentNoteId = '';
  let currentTask = null;
  let copied = false;
  let allowAutoCopy = false;
  let autoCopiedTask = '';
  let injectionPromise = null;
  const pendingExtractions = new Map();

  function send(message) {
    return chrome.runtime.sendMessage(message).then(response => {
      if (!response || !response.ok) throw new Error(response && response.error || 'EXTENSION_NO_RESPONSE');
      return response;
    });
  }

  function currentIdentity() {
    return XhsSites.detectSite(location.href);
  }

  function currentItemId() {
    const identity = currentIdentity();
    return identity ? identity.itemId : '';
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

  function render() {
    if (!button) return;
    const view = XhsViewState.viewForTask(currentTask, { copied });
    if (button.textContent !== view.label) {
      button.textContent = view.label;
      button.animate([
        { opacity: 0.55, transform: 'translateY(2px)' },
        { opacity: 1, transform: 'translateY(0)' },
      ], { duration: 180, easing: 'ease-out' });
    }
    button.disabled = view.disabled;
    button.title = view.detail || '';
    button.setAttribute('aria-label', view.detail ? `${view.label}。${view.detail}` : view.label);
    button.setAttribute('aria-busy', String(view.busy));
    if (currentTask && currentTask.status === 'completed' && allowAutoCopy &&
        autoCopiedTask !== `${currentTask.noteId}:${currentTask.updatedAt}`) {
      autoCopiedTask = `${currentTask.noteId}:${currentTask.updatedAt}`;
      copyCurrentResult();
    }
  }

  async function copyCurrentResult() {
    if (!currentTask || currentTask.noteId !== currentNoteId || currentTask.status !== 'completed') return;
    const noteId = currentNoteId;
    const markdown = currentTask.result && currentTask.result.markdown;
    if (!markdown) return;
    copied = false;
    try {
      await navigator.clipboard.writeText(markdown);
      copied = true;
    } catch (error) {
      const textarea = document.createElement('textarea');
      textarea.value = markdown;
      textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none;';
      document.body.appendChild(textarea);
      textarea.select();
      try {
        copied = document.execCommand('copy') === true;
      } catch (fallbackError) {
        copied = false;
      }
      textarea.remove();
    }
    if (noteId !== currentNoteId) return;
    allowAutoCopy = false;
    render();
  }

  async function startOrCopy() {
    const noteId = currentNoteId;
    if (!noteId) return;
    if (currentTask && currentTask.status === 'completed') {
      allowAutoCopy = false;
      await copyCurrentResult();
      return;
    }
    const safelyResettable = XhsViewState.canSafelyRetry(currentTask);
    if (safelyResettable) {
      await send({ type: 'XHS_RESET_TASK', noteId });
      if (noteId !== currentNoteId) return;
      currentTask = null;
    }
    allowAutoCopy = true;
    copied = false;
    currentTask = currentTask || { noteId, status: 'preparing' };
    render();
    try {
      const extracted = await extractCurrentItem(noteId);
      if (extracted.media.noteId !== noteId || currentItemId() !== noteId) return;
      XhsMedia.validateMediaForSubmission(extracted.media, { allowMissingSize: true });
      const response = await send({
        type: 'XHS_START',
        payload: { noteId, media: extracted.media, metadata: extracted.metadata },
      });
      if (noteId !== currentNoteId) return;
      currentTask = response.task;
      render();
    } catch (error) {
      if (noteId !== currentNoteId) return;
      allowAutoCopy = false;
      currentTask = { noteId, status: 'failed', error: String(error.message || error) };
      render();
      if (/API_KEY_NOT_CONFIGURED/.test(error.message)) chrome.runtime.openOptionsPage();
    }
  }

  function findXhsMount() {
    return Array.from(document.querySelectorAll('.interact-container')).find(element =>
      element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0
    );
  }

  function findFloatingMount() {
    if (!document.body) return null;
    if (!floatingMount || !floatingMount.isConnected) {
      floatingMount = document.querySelector('.xhs-transcript-floating-mount');
      if (!floatingMount) {
        floatingMount = document.createElement('div');
        floatingMount.className = 'xhs-transcript-floating-mount';
        document.body.appendChild(floatingMount);
      }
    }
    return floatingMount;
  }

  function syncPage() {
    const identity = currentIdentity();
    const noteId = identity ? identity.itemId : '';
    if (noteId !== currentNoteId) {
      currentNoteId = noteId;
      currentTask = null;
      copied = false;
      allowAutoCopy = false;
      autoCopiedTask = '';
      if (noteId) {
        send({ type: 'XHS_GET_TASK', noteId })
          .then(response => {
            if (noteId !== currentNoteId) return;
            currentTask = response.task;
            render();
          }).catch(() => {});
      }
    }
    const mount = identity && identity.site === 'xhs'
      ? findXhsMount()
      : identity && findFloatingMount();
    if (mount && !button) {
      button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-live', 'polite');
      button.addEventListener('click', startOrCopy);
    }
    if (button) {
      const className = identity && identity.site === 'xhs'
        ? 'xhs-transcript-button'
        : 'xhs-transcript-button xhs-transcript-floating';
      if (button.className !== className) button.className = className;
    }
    if (mount && button && button.parentElement !== mount) mount.appendChild(button);
    if (!mount && button) {
      button.remove();
      if (floatingMount) {
        floatingMount.remove();
        floatingMount = null;
      }
    }
    render();
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.type === 'XHS_EXTRACT_LINK_MEDIA') {
      const identity = currentIdentity();
      if (!identity || identity.itemId !== message.noteId) {
        sendResponse({ ok: false, error: 'CURRENT_ITEM_NOT_IN_PAGE' });
        return;
      }
      extractCurrentItem(message.noteId)
        .then(result => sendResponse({ ok: true, result }))
        .catch(error => sendResponse({ ok: false, error: String(error.message || error) }));
      return true;
    }
    if (message.type === 'XHS_TOOLBAR_START') startOrCopy();
    if (message.type === 'XHS_TASK_UPDATED' && message.task && message.task.noteId === currentNoteId) {
      currentTask = message.task;
      render();
    }
  });

  syncPage();
  setInterval(syncPage, 1000);
})();
