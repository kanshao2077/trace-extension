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

  function parseDouyinVideoId(pageUrl) {
    try {
      const url = new URL(pageUrl);
      if (!/(^|\.)douyin\.com$/i.test(url.hostname)) return '';
      const modalId = url.searchParams.get('modal_id') || '';
      if (/^\d{10,25}$/.test(modalId)) return modalId;
      return url.pathname.match(/\/video\/(\d{10,25})(?:\/|$)/)?.[1] || '';
    } catch (error) {
      return '';
    }
  }

  function parseXiaoyuzhouEpisodeId(pageUrl) {
    try {
      const url = new URL(pageUrl);
      if (!/(^|\.)xiaoyuzhoufm\.com$/i.test(url.hostname)) return '';
      const match = url.pathname.match(/\/episode\/([a-f0-9]{24})(?:\/|$)/i);
      return match ? match[1].toLowerCase() : '';
    } catch (error) {
      return '';
    }
  }

  function parsePageItemId(pageUrl) {
    const xhsId = parseXhsNoteId(pageUrl);
    if (xhsId) return xhsId;
    const douyinId = parseDouyinVideoId(pageUrl);
    if (douyinId) return `douyin:${douyinId}`;
    const xiaoyuzhouId = parseXiaoyuzhouEpisodeId(pageUrl);
    if (xiaoyuzhouId) return `xiaoyuzhou:${xiaoyuzhouId}`;
    return '';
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

  function normalizeMediaUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'http:' && /(^|\.)xhscdn\.com$/i.test(url.hostname)) url.protocol = 'https:';
      return url.href;
    } catch (error) {
      return '';
    }
  }

  function extractCurrentNoteFromState({ pageUrl, state, activeVideo = null }) {
    const noteId = parseXhsNoteId(pageUrl);
    if (!noteId) throw new Error('NOTE_ID_MISSING');
    const note = state && state.note && state.note.noteDetailMap &&
      state.note.noteDetailMap[noteId] && state.note.noteDetailMap[noteId].note;
    if (!note) throw new Error('CURRENT_NOTE_NOT_IN_STATE');
    if (note.type !== 'video') throw new Error('CURRENT_NOTE_NOT_VIDEO');

    let mediaData = note.video && note.video.media;
    if (!mediaData && note.video && typeof note.video.mediaV2 === 'string') {
      try {
        mediaData = JSON.parse(note.video.mediaV2);
      } catch (error) {
        throw new Error('CURRENT_NOTE_MEDIA_JSON_INVALID');
      }
    }
    const streamGroups = mediaData && mediaData.stream || {};
    const candidates = Object.values(streamGroups).flatMap(group => Array.isArray(group) ? group : [])
      .map(stream => ({
        noteId,
        url: normalizeMediaUrl(stream.masterUrl || stream.master_url),
        durationSeconds: Number.isFinite(stream.duration) ? stream.duration / 1000 :
          knownDuration(mediaData.video && mediaData.video.duration),
        sizeBytes: Number.isFinite(stream.size) ? stream.size : null,
        contentType: stream.format === 'mp4' ? 'video/mp4' : '',
      }))
      .filter(candidate => validMediaUrl(candidate.url));
    const media = selectCurrentNoteMedia({ pageUrl, candidates, activeVideo });
    return {
      media,
      metadata: {
        title: String(note.title || '').trim(),
        author: String(note.user && (note.user.nickname || note.user.nickName) || '').trim(),
        source: '小红书',
        sourceUrl: pageUrl,
        durationSeconds: media.durationSeconds,
      },
    };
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
      if (uniqueUrls.size > 1) {
        const activeDuration = knownDuration(activeVideo && activeVideo.duration);
        if (!activeDuration) throw new Error('AMBIGUOUS_CURRENT_NOTE_MEDIA');
        const aligned = matching.filter(candidate =>
          knownDuration(candidate.durationSeconds) && Math.abs(candidate.durationSeconds - activeDuration) <= 1
        );
        if (!aligned.length) throw new Error('ACTIVE_VIDEO_DURATION_MISMATCH');
        selected = aligned.slice().sort((a, b) => {
          const aSize = Number.isFinite(a.sizeBytes) && a.sizeBytes > 0 ? a.sizeBytes : Infinity;
          const bSize = Number.isFinite(b.sizeBytes) && b.sizeBytes > 0 ? b.sizeBytes : Infinity;
          return aSize - bSize || a.url.localeCompare(b.url);
        })[0];
      } else {
        selected = matching[0] || null;
      }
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

  function validateMediaForSubmission(media, { allowMissingSize = false } = {}) {
    const local = /^local:[a-f0-9]{64}$/.test(media?.noteId) &&
      /^oss:\/\/dashscope-instant\/[a-zA-Z0-9_./-]+$/.test(media.url);
    if (!local && (!media || !parsePageItemId(media.sourceUrl) || parsePageItemId(media.sourceUrl) !== media.noteId)) {
      throw new Error('MEDIA_NOT_BOUND_TO_CURRENT_NOTE');
    }
    if (!local && !validMediaUrl(media.url)) throw new Error('MEDIA_URL_INVALID');
    if (!hasSupportedMediaType(media)) throw new Error('MEDIA_TYPE_UNSUPPORTED');
    if (!knownDuration(media.durationSeconds)) throw new Error('MEDIA_DURATION_UNKNOWN');
    if (media.durationSeconds > LIMITS.maxDurationSeconds) throw new Error('MEDIA_DURATION_TOO_LONG');
    if (!allowMissingSize && (!Number.isFinite(media.sizeBytes) || media.sizeBytes <= 0)) {
      throw new Error('MEDIA_SIZE_UNKNOWN');
    }
    if (Number.isFinite(media.sizeBytes) && media.sizeBytes > LIMITS.maxSizeBytes) {
      throw new Error('MEDIA_TOO_LARGE');
    }
    return true;
  }

  function readSizeBytes(headers) {
    const contentLength = Number(headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > 1) return contentLength;
    const contentRange = headers.get('content-range') || '';
    const match = contentRange.match(/\/(\d+)\s*$/);
    return match ? Number(match[1]) : null;
  }

  async function probeMedia(fetchImpl, url) {
    const attempts = [
      { method: 'HEAD' },
      { method: 'GET', headers: { Range: 'bytes=0-0' } },
    ];
    let lastError = null;
    for (const options of attempts) {
      try {
        const response = await fetchImpl(url, options);
        if (!response.ok) {
          lastError = new Error(`MEDIA_PROBE_HTTP_${response.status}`);
          continue;
        }
        const sizeBytes = readSizeBytes(response.headers);
        if (!sizeBytes) {
          lastError = new Error('MEDIA_SIZE_UNKNOWN');
          continue;
        }
        return {
          contentType: response.headers.get('content-type') || '',
          sizeBytes,
        };
      } catch (error) {
        lastError = new Error('MEDIA_PROBE_NETWORK');
      }
    }
    throw lastError || new Error('MEDIA_PROBE_FAILED');
  }

  return {
    LIMITS,
    parseXhsNoteId,
    parseDouyinVideoId,
    parseXiaoyuzhouEpisodeId,
    parsePageItemId,
    extractCurrentNoteFromState,
    selectCurrentNoteMedia,
    validateMediaForSubmission,
    validMediaUrl,
    normalizeMediaUrl,
    probeMedia,
  };
});
