(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsMedia = api;
})(globalThis, function () {
  'use strict';

  const LIMITS = Object.freeze({
    maxDurationSeconds: 12 * 60 * 60,
    maxSizeBytes: 2 * 1024 * 1024 * 1024,
  });

  function parseXhsNoteId(pageUrl) {
    try {
      const url = new URL(pageUrl);
      if (!/(^|\.)xiaohongshu\.com$/i.test(url.hostname)) return '';
      const match = url.pathname.match(/\/(?:explore|discovery\/item)\/([a-f0-9]{24})(?:\/|$)/i);
      return match ? match[1].toLowerCase() : '';
    } catch (error) {
      return '';
    }
  }

  function validMediaUrl(value) {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch (error) {
      return false;
    }
  }

  function knownDuration(value) {
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function selectCurrentNoteMedia({ pageUrl, candidates = [], activeVideo = null }) {
    const noteId = parseXhsNoteId(pageUrl);
    if (!noteId) throw new Error('NOTE_ID_MISSING');

    const matching = candidates.filter(candidate =>
      candidate && candidate.noteId === noteId && validMediaUrl(candidate.url)
    );
    let selected = null;

    if (activeVideo && validMediaUrl(activeVideo.currentSrc || activeVideo.url || '')) {
      const activeUrl = activeVideo.currentSrc || activeVideo.url;
      selected = matching.find(candidate => candidate.url === activeUrl) || null;
      if (!selected && activeVideo.noteId === noteId) {
        selected = { noteId, url: activeUrl };
      }
      if (!selected) throw new Error('ACTIVE_VIDEO_NOT_BOUND_TO_CURRENT_NOTE');
    } else {
      const uniqueUrls = new Set(matching.map(candidate => candidate.url));
      if (uniqueUrls.size > 1) throw new Error('AMBIGUOUS_CURRENT_NOTE_MEDIA');
      selected = matching[0] || null;
    }

    if (!selected) throw new Error('CURRENT_NOTE_MEDIA_NOT_FOUND');
    return {
      noteId,
      sourceUrl: pageUrl,
      url: selected.url,
      durationSeconds: knownDuration(activeVideo && activeVideo.duration) ??
        knownDuration(selected.durationSeconds),
      contentType: selected.contentType || '',
      sizeBytes: Number.isFinite(selected.sizeBytes) ? selected.sizeBytes : null,
    };
  }

  function hasSupportedMediaType(media) {
    const contentType = String(media.contentType || '').toLowerCase().split(';')[0];
    if (/^(audio|video)\//.test(contentType)) return true;
    if (contentType && contentType !== 'application/octet-stream') return false;
    try {
      return /\.(aac|flac|m4a|mp3|mp4|mpeg|ogg|opus|wav|webm)(\?|$)/i.test(new URL(media.url).pathname);
    } catch (error) {
      return false;
    }
  }

  function validateMediaForSubmission(media) {
    if (!media || !parseXhsNoteId(media.sourceUrl) || parseXhsNoteId(media.sourceUrl) !== media.noteId) {
      throw new Error('MEDIA_NOT_BOUND_TO_CURRENT_NOTE');
    }
    if (!validMediaUrl(media.url)) throw new Error('MEDIA_URL_INVALID');
    if (!hasSupportedMediaType(media)) throw new Error('MEDIA_TYPE_UNSUPPORTED');
    if (!knownDuration(media.durationSeconds)) throw new Error('MEDIA_DURATION_UNKNOWN');
    if (media.durationSeconds > LIMITS.maxDurationSeconds) throw new Error('MEDIA_DURATION_TOO_LONG');
    if (!Number.isFinite(media.sizeBytes) || media.sizeBytes <= 0) throw new Error('MEDIA_SIZE_UNKNOWN');
    if (media.sizeBytes > LIMITS.maxSizeBytes) throw new Error('MEDIA_TOO_LARGE');
    return true;
  }

  async function probeMedia(fetchImpl, url) {
    const response = await fetchImpl(url, { method: 'HEAD' });
    if (!response.ok) throw new Error(`MEDIA_PROBE_HTTP_${response.status}`);
    const size = Number(response.headers.get('content-length'));
    return {
      contentType: response.headers.get('content-type') || '',
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
    };
  }

  return {
    LIMITS,
    parseXhsNoteId,
    selectCurrentNoteMedia,
    validateMediaForSubmission,
    probeMedia,
  };
});
