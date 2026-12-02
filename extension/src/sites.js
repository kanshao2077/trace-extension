(function (root, factory) {
  const mediaApi = typeof module === 'object' && module.exports
    ? require('./xhs.js')
    : root.XhsMedia;
  const api = factory(mediaApi);
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsSites = api;
})(globalThis, function (XhsMedia) {
  'use strict';

  function detectSite(pageUrl) {
    const xhsId = XhsMedia.parseXhsNoteId(pageUrl);
    if (xhsId) return { site: 'xhs', itemId: xhsId, label: '小红书' };
    const douyinId = XhsMedia.parseDouyinVideoId(pageUrl);
    if (douyinId) return { site: 'douyin', itemId: `douyin:${douyinId}`, label: '抖音' };
    const episodeId = XhsMedia.parseXiaoyuzhouEpisodeId(pageUrl);
    if (episodeId) return { site: 'xiaoyuzhou', itemId: `xiaoyuzhou:${episodeId}`, label: '小宇宙' };
    return null;
  }

  function extractShareUrl(value) {
    const text = String(value || '').replace(/(https?)\\:(?=\/\/)/gi, '$1:').trim();
    if (!text) return '';
    const matches = text.match(/https?:\/\/[^\s<>"']+/gi) || [];
    for (const match of matches) {
      const cleaned = match
        .split(/[，。；！？、）】》\u3400-\u9fff]/)[0]
        .replace(/[\]\)\.,;!?]+$/g, '');
      try {
        const url = new URL(cleaned);
        if (['http:', 'https:'].includes(url.protocol)) return url.href;
      } catch (error) {}
    }
    return '';
  }

  function metaContent(documentRef, selectors) {
    for (const selector of selectors) {
      try {
        const element = documentRef.querySelector(selector);
        const value = element && element.getAttribute && element.getAttribute('content');
        if (String(value || '').trim()) return String(value).trim();
      } catch (error) {}
    }
    return '';
  }

  function textContent(element) {
    return String(element && element.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function mediaUrlFromElement(element) {
    if (!element) return '';
    const source = typeof element.querySelector === 'function' ? element.querySelector('source') : null;
    return String(element.currentSrc || element.src || (source && source.src) || '');
  }

  function rectFor(element) {
    try {
      const rect = element.getBoundingClientRect();
      return {
        width: Math.max(0, Number(rect.width) || 0),
        height: Math.max(0, Number(rect.height) || 0),
      };
    } catch (error) {
      return { width: 0, height: 0 };
    }
  }

  function chooseMediaElement(documentRef, selector) {
    let elements = [];
    try {
      elements = Array.from(documentRef.querySelectorAll(selector));
    } catch (error) {
      return null;
    }
    const candidates = elements
      .map(element => ({ element, url: mediaUrlFromElement(element) }))
      .filter(candidate => XhsMedia.validMediaUrl(candidate.url));
    if (!candidates.length) return null;

    const playing = candidates.find(candidate =>
      !candidate.element.paused && !candidate.element.ended && candidate.element.readyState >= 2
    );
    if (playing) return playing.element;

    const scored = candidates.map(candidate => {
      const rect = rectFor(candidate.element);
      const visibleArea = rect.width * rect.height;
      const readyScore = (Number(candidate.element.readyState) || 0) * 1000;
      const durationScore = Number.isFinite(candidate.element.duration) ? 100 : 0;
      return { candidate, score: visibleArea + readyScore + durationScore };
    });
    scored.sort((a, b) => b.score - a.score || a.candidate.url.localeCompare(b.candidate.url));
    return scored[0].candidate.element;
  }

  function parseIsoDuration(value) {
    const match = String(value || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/i);
    if (!match) return null;
    const days = Number(match[1] || 0);
    const hours = Number(match[2] || 0);
    const minutes = Number(match[3] || 0);
    const seconds = Number(match[4] || 0);
    const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
    return total > 0 ? total : null;
  }

  function flattenJsonLd(value, output = []) {
    if (!value || typeof value !== 'object') return output;
    if (Array.isArray(value)) {
      value.forEach(item => flattenJsonLd(item, output));
      return output;
    }
    output.push(value);
    if (value['@graph']) flattenJsonLd(value['@graph'], output);
    return output;
  }

  function isPodcastEpisode(value) {
    const type = value && value['@type'];
    return type === 'PodcastEpisode' || (Array.isArray(type) && type.includes('PodcastEpisode'));
  }

  function podcastEpisodeFromDocument(documentRef) {
    let scripts = [];
    try {
      scripts = Array.from(documentRef.querySelectorAll('script[type="application/ld+json"]'));
    } catch (error) {
      return null;
    }
    for (const script of scripts) {
      try {
        const objects = flattenJsonLd(JSON.parse(script.textContent || ''));
        const episode = objects.find(isPodcastEpisode);
        if (episode) return episode;
      } catch (error) {}
    }
    return null;
  }

  function cleanTitle(value, fallback) {
    return String(value || fallback || '')
      .replace(/\s*[|｜]\s*小宇宙.*$/i, '')
      .replace(/\s*-\s*抖音.*$/i, '')
      .trim();
  }

  function directResult({ identity, pageUrl, url, durationSeconds, title, author, contentType = '' }) {
    const normalizedUrl = XhsMedia.normalizeMediaUrl(url);
    if (!XhsMedia.validMediaUrl(normalizedUrl)) throw new Error('CURRENT_PAGE_MEDIA_NOT_FOUND');
    const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : null;
    if (!duration) throw new Error('MEDIA_DURATION_UNKNOWN');
    return {
      media: {
        noteId: identity.itemId,
        sourceUrl: pageUrl,
        url: normalizedUrl,
        durationSeconds: duration,
        contentType,
        sizeBytes: null,
      },
      metadata: {
        title: cleanTitle(title, '未命名文稿'),
        author: String(author || '').replace(/^@+/, '').trim(),
        source: identity.label,
        sourceUrl: pageUrl,
        durationSeconds: duration,
      },
    };
  }

  function extractDouyin(documentRef, pageUrl, identity) {
    // A preloaded neighbour can have a direct URL while the playing video uses a blob.
    const videos = Array.from(documentRef.querySelectorAll('video'));
    const playing = videos.filter(item => !item.paused && !item.ended && item.readyState >= 2);
    // Do not use a preloaded neighbour merely because it has a downloadable src.
    const video = videos.length === 1 ? videos[0] : playing.length === 1 ? playing[0] : null;
    let url = mediaUrlFromElement(video);
    if (video && !XhsMedia.validMediaUrl(url)) {
      const sources = video.querySelectorAll ? Array.from(video.querySelectorAll('source')) : [];
      const direct = [video.src, ...sources.map(source => source.src)].find(XhsMedia.validMediaUrl);
      if (!direct && url.startsWith('blob:')) throw new Error('DOUYIN_LOCAL_STREAM');
      url = direct || '';
    }
    const title = metaContent(documentRef, [
      'meta[property="og:title"]',
      'meta[name="twitter:title"]',
    ]) || cleanTitle(documentRef.title, '');
    const author = metaContent(documentRef, [
      'meta[name="author"]',
      'meta[property="og:author"]',
    ]) || textContent(documentRef.querySelector && documentRef.querySelector('[data-e2e="video-author-info"]'))
      || textContent(documentRef.querySelector && documentRef.querySelector('.account-name'));
    return directResult({
      identity,
      pageUrl,
      url,
      durationSeconds: video && video.duration,
      title,
      author,
      contentType: 'video/mp4',
    });
  }

  function extractXiaoyuzhou(documentRef, pageUrl, identity) {
    const episode = podcastEpisodeFromDocument(documentRef);
    const audio = chooseMediaElement(documentRef, 'audio');
    const associatedMedia = episode && episode.associatedMedia;
    const audioUrl = (associatedMedia && (associatedMedia.contentUrl || associatedMedia.url)) ||
      metaContent(documentRef, ['meta[property="og:audio"]', 'meta[property="og:audio:secure_url"]']) ||
      mediaUrlFromElement(audio);
    const series = episode && episode.partOfSeries;
    const title = (episode && episode.name) ||
      metaContent(documentRef, ['meta[property="og:title"]']) ||
      cleanTitle(documentRef.title, '');
    const author = (series && series.name) || metaContent(documentRef, ['meta[name="author"]']) || '';
    const durationSeconds = parseIsoDuration(episode && episode.timeRequired) || (audio && audio.duration);
    return directResult({
      identity,
      pageUrl,
      url: audioUrl,
      durationSeconds,
      title,
      author,
    });
  }

  function extractCurrentMedia(documentRef, pageUrl) {
    const identity = detectSite(pageUrl);
    if (!identity) throw new Error('UNSUPPORTED_PAGE');
    if (identity.site === 'xhs') throw new Error('XHS_STATE_EXTRACTOR_REQUIRED');
    if (identity.site === 'douyin') return extractDouyin(documentRef, pageUrl, identity);
    if (identity.site === 'xiaoyuzhou') return extractXiaoyuzhou(documentRef, pageUrl, identity);
    throw new Error('UNSUPPORTED_PAGE');
  }

  function htmlAttribute(tag, name) {
    const match = String(tag).match(new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
    return match ? (match[1] ?? match[2] ?? '') : '';
  }

  function htmlMetaContent(html, property) {
    const tags = String(html).match(/<meta\b[^>]*>/gi) || [];
    for (const tag of tags) {
      const key = htmlAttribute(tag, 'property') || htmlAttribute(tag, 'name');
      if (key.toLowerCase() === property.toLowerCase()) {
        return htmlAttribute(tag, 'content').replace(/&amp;/g, '&').trim();
      }
    }
    return '';
  }

  function podcastEpisodeFromHtml(html) {
    const scripts = String(html).match(/<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>[\s\S]*?<\/script>/gi) || [];
    for (const script of scripts) {
      const body = script.replace(/^<script\b[^>]*>/i, '').replace(/<\/script>$/i, '').trim();
      try {
        const objects = flattenJsonLd(JSON.parse(body));
        const episode = objects.find(isPodcastEpisode);
        if (episode) return episode;
      } catch (error) {}
    }
    return null;
  }

  function extractXiaoyuzhouHtml(html, pageUrl) {
    const identity = detectSite(pageUrl);
    if (!identity || identity.site !== 'xiaoyuzhou') throw new Error('UNSUPPORTED_PAGE');
    const episode = podcastEpisodeFromHtml(html);
    const associatedMedia = episode && episode.associatedMedia;
    const url = (associatedMedia && (associatedMedia.contentUrl || associatedMedia.url)) ||
      htmlMetaContent(html, 'og:audio');
    const series = episode && episode.partOfSeries;
    return directResult({
      identity,
      pageUrl,
      url,
      durationSeconds: parseIsoDuration(episode && episode.timeRequired),
      title: (episode && episode.name) || htmlMetaContent(html, 'og:title'),
      author: series && series.name,
    });
  }

  return {
    detectSite,
    extractShareUrl,
    extractCurrentMedia,
    extractXiaoyuzhouHtml,
    parseIsoDuration,
  };
});
