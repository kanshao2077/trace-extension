// Shared by the page-side reader and the extension worker. No account data is read here.
(function (root) {
  'use strict';
  const maxBytes = 100 * 1024 * 1024;
  function parseData(value) {
    if (typeof value !== 'string' || value.length > 8 * 1024 * 1024) return null;
    try {
      const text = value.trim().startsWith('%') ? decodeURIComponent(value) : value;
      // JSON numbers cannot represent all 19-digit Douyin IDs.
      return JSON.parse(text.replace(/("(?:aweme_id|awemeId)"\s*:\s*)(\d{16,})(?=\s*[,}])/g, '$1"$2"'));
    } catch { return null; }
  }

  function findItem(data, id) {
    const stack = [data];
    let budget = 40000;
    while (stack.length && --budget) {
      const item = stack.pop();
      if (!item || typeof item !== 'object') continue;
      const itemId = item.aweme_id ?? item.awemeId;
      if (itemId != null && item.video) {
        if (String(itemId) === id) return item;
        continue;
      }
      for (const child of Object.values(item)) if (child && typeof child === 'object') stack.push(child);
    }
    return null;
  }

  function allowedUrl(raw) {
    if (typeof raw !== 'string') return false;
    try {
      const u = new URL(raw);
      return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
        /(^|\.)(douyinvod\.com|bytecdn\.cn|douyin\.com|ixigua\.com|zjcdn\.com|bytevod\.com|byteimg\.com)$/.test(u.hostname);
    } catch { return false; }
  }

  function candidates(item, id, resources = []) {
    const result = [];
    const seen = new Set();
    function add(raw, size, kind) {
      if (!allowedUrl(raw) || seen.has(raw) || size > maxBytes) return;
      seen.add(raw);
      result.push({ url: raw, size: Number(size) || 0, kind });
    }
    function addresses(holder, kind) {
      if (!holder) return;
      const urls = holder.url_list ?? holder.urlList ?? holder;
      const entries = Array.isArray(urls) ? urls : [urls.main_url, urls.mainUrl, urls.backup_url, urls.backupUrl, urls.src];
      for (const entry of entries) {
        const url = typeof entry === 'string' ? entry : entry?.src ?? entry?.url;
        add(url, holder.size ?? holder.data_size ?? holder.dataSize, kind);
      }
    }
    const audioIds = new Set();
    const video = String(item?.aweme_id ?? item?.awemeId) === id ? item.video : null;
    const audioTracks = video?.bit_rate_audio ?? video?.bitRateAudio;
    for (const track of Array.isArray(audioTracks) ? audioTracks : []) {
      const meta = track.audio_meta ?? track.audioMeta ?? track.play_addr ?? track.playAddr;
      addresses(meta, 'audio');
      if (meta?.file_id || meta?.fileId) audioIds.add(String(meta.file_id ?? meta.fileId));
    }
    const model = parseData(video?.video_model ?? video?.videoModel) || {};
    const modelTracks = model.dynamic_video?.dynamic_audio_list ?? model.dynamicAudioList;
    for (const track of Array.isArray(modelTracks) ? modelTracks : []) {
      addresses(track, 'audio');
    }
    const videoId = video?.play_addr?.uri ?? video?.playAddr?.uri ?? model.video_id;
    for (const raw of resources) {
      if (!allowedUrl(raw) || !/media-audio/i.test(raw)) continue;
      const q = new URL(raw).searchParams;
      const ids = [q.get('vid'), q.get('video_id')];
      if (audioIds.has(q.get('file_id')) || q.get('aweme_id') === id || ids.includes(id) || (videoId && ids.includes(videoId))) add(raw, 0, 'audio');
    }
    addresses(video?.play_addr ?? video?.playAddr, 'video');
    return result.slice(0, 8);
  }

  function boxes(view, start, end) {
    const found = [];
    for (let p = start; p < end;) {
      if (end - p < 8) throw new Error('DOUYIN_INCOMPLETE_MEDIA');
      let n = view.getUint32(p), header = 8;
      if (n === 1 && end - p < 16) throw new Error('DOUYIN_INCOMPLETE_MEDIA');
      if (n === 1) { n = Number(view.getBigUint64(p + 8)); header = 16; }
      if (!n) n = end - p;
      if (n < header || n > end - p || found.length >= 100000) throw new Error('DOUYIN_INCOMPLETE_MEDIA');
      const type = String.fromCharCode(...new Uint8Array(view.buffer, p + 4, 4));
      found.push({ type, start: p + header, end: p + n });
      p += n;
    }
    return found;
  }

  // Fragmented MP4 often has no duration in mdhd. Check the entire audio
  // sample timeline, including sequence gaps, instead of trusting the movie header.
  function fragmentDuration(v, top, movie, track, timescale) {
    const tk = track.find(b => b.type === 'tkhd');
    if (!tk) return NaN;
    const id = v.getUint32(tk.start + (v.getUint8(tk.start) === 1 ? 20 : 12));
    const mvex = movie.find(b => b.type === 'mvex');
    const trex = mvex && boxes(v, mvex.start, mvex.end).find(b =>
      b.type === 'trex' && v.getUint32(b.start + 4) === id);
    let end = 0, firstTime;
    for (let index = 0; index < top.length; index++) {
      const moof = top[index];
      if (moof.type !== 'moof') continue;
      for (const traf of boxes(v, moof.start, moof.end).filter(b => b.type === 'traf')) {
        const children = boxes(v, traf.start, traf.end);
        const h = children.find(b => b.type === 'tfhd');
        if (!h || v.getUint32(h.start + 4) !== id) continue;
        if (top[index + 1]?.type !== 'mdat' || top[index + 1].end <= top[index + 1].start) return NaN;
        const flags = v.getUint32(h.start) & 0xffffff;
        let cursor = h.start + 8 + (flags & 1 ? 8 : 0) + (flags & 2 ? 4 : 0);
        const defaultDuration = flags & 8 ? v.getUint32(cursor) : trex && v.getUint32(trex.start + 12);
        const tfdt = children.find(b => b.type === 'tfdt');
        if (tfdt) {
          const time = v.getUint8(tfdt.start) === 1 ? Number(v.getBigUint64(tfdt.start + 4)) : v.getUint32(tfdt.start + 4);
          if (firstTime === undefined) { firstTime = time; end = time; }
          if (Math.abs(end - time) > 1) return NaN;
        }
        firstTime ??= 0;
        for (const run of children.filter(b => b.type === 'trun')) {
          const f = v.getUint32(run.start) & 0xffffff;
          const count = v.getUint32(run.start + 4);
          cursor = run.start + 8 + (f & 1 ? 4 : 0) + (f & 4 ? 4 : 0);
          const stride = [0x100, 0x200, 0x400, 0x800].filter(bit => f & bit).length * 4;
          if (count > 4000000 || cursor + count * stride > run.end) return NaN;
          if (!(f & 0x100)) end += count * (defaultDuration || 0);
          else for (let i = 0; i < count; i++, cursor += stride) end += v.getUint32(cursor);
        }
      }
    }
    return (end - firstTime) / timescale;
  }

  function checkAudio(buffer, seconds) {
    const v = new DataView(buffer);
    const top = boxes(v, 0, buffer.byteLength);
    const moov = top.find(b => b.type === 'moov');
    if (!moov || !top.some(b => b.type === 'mdat' && b.end > b.start)) throw new Error('DOUYIN_INCOMPLETE_MEDIA');
    const movie = boxes(v, moov.start, moov.end);
    const fragmented = top.some(b => b.type === 'moof');
    for (const track of movie.filter(b => b.type === 'trak')) {
      const trackBoxes = boxes(v, track.start, track.end);
      const mdia = trackBoxes.find(b => b.type === 'mdia');
      if (!mdia) continue;
      const children = boxes(v, mdia.start, mdia.end);
      const handler = children.find(b => b.type === 'hdlr');
      if (!handler || handler.end - handler.start < 12 || v.getUint32(handler.start + 8) !== 0x736f756e) continue;
      const h = children.find(b => b.type === 'mdhd');
      if (!h) continue;
      const wide = v.getUint8(h.start) === 1;
      const pos = h.start + (wide ? 20 : 12);
      if (pos + (wide ? 12 : 8) > h.end) continue;
      const timescale = v.getUint32(pos);
      const ticks = wide ? Number(v.getBigUint64(pos + 4)) : v.getUint32(pos + 4);
      const duration = fragmented ? fragmentDuration(v, top, movie, trackBoxes, timescale) : ticks / timescale;
      if (Number.isFinite(duration) && duration > 0 && Math.abs(duration - seconds) <= Math.max(1, seconds * 0.005)) return;
    }
    throw new Error('DOUYIN_INCOMPLETE_MEDIA');
  }

  async function readFile(response, candidate, seconds) {
    const expected = Number(response.headers.get('content-length')) || 0;
    let rejection;
    if (!response.ok) rejection = 'MEDIA_PROBE_HTTP_' + response.status;
    else if (response.status !== 200 || response.headers.get('content-range')) rejection = 'DOUYIN_INCOMPLETE_MEDIA';
    else if (expected > maxBytes || candidate.size > maxBytes) rejection = 'MEDIA_TOO_LARGE';
    if (rejection) {
      await response.body?.cancel().catch(() => {});
      throw new Error(rejection);
    }
    const reader = response.body.getReader(), parts = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > maxBytes) throw new Error('MEDIA_TOO_LARGE');
        parts.push(value);
      }
    } finally { await reader.cancel().catch(() => {}); }
    if (!size || (candidate.size && size !== candidate.size) || (expected && size !== expected)) {
      throw new Error('DOUYIN_INCOMPLETE_MEDIA');
    }
    const audio = candidate.kind === 'audio';
    const file = new File(parts, audio ? 'track.m4a' : 'work.mp4', { type: audio ? 'audio/mp4' : 'video/mp4' });
    checkAudio(await file.arrayBuffer(), seconds);
    return file;
  }

  const api = { parseData, findItem, candidates, allowedUrl, checkAudio, readFile };
  if (typeof module === 'object') module.exports = api;
  root.TraceDouyin = api;
})(globalThis);
