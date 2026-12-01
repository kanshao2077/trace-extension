(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.XhsTranscript = api;
})(globalThis, function () {
  'use strict';

  function cleanText(value) {
    return String(value || '').replace(/[\r\n]+/g, ' ').trim();
  }

  function formatTimestamp(milliseconds) {
    const seconds = Math.max(0, Math.floor(milliseconds / 1000));
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainder = seconds % 60;
    const mm = String(minutes).padStart(2, '0');
    const ss = String(remainder).padStart(2, '0');
    return hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`;
  }

  function formatDuration(seconds) {
    return formatTimestamp(seconds * 1000);
  }

  function parseTranscriptionResult(data) {
    const transcripts = Array.isArray(data && data.transcripts) ? data.transcripts : [];
    const sentences = [];
    transcripts.forEach(transcript => {
      const nested = Array.isArray(transcript.sentences) ? transcript.sentences : [];
      let sentenceCount = 0;
      nested.forEach(sentence => {
        const text = cleanText(sentence.text);
        if (!text) return;
        sentenceCount += 1;
        sentences.push({
          beginTimeMs: Number.isFinite(sentence.begin_time) ? sentence.begin_time : null,
          endTimeMs: Number.isFinite(sentence.end_time) ? sentence.end_time : null,
          text,
        });
      });
      if (sentenceCount === 0 && cleanText(transcript.text)) {
        sentences.push({ beginTimeMs: null, endTimeMs: null, text: cleanText(transcript.text) });
      }
    });
    if (sentences.length === 0 && cleanText(data && data.text)) {
      sentences.push({ beginTimeMs: null, endTimeMs: null, text: cleanText(data.text) });
    }
    if (sentences.length === 0) throw new Error('NO_SPEECH_TRANSCRIPT');
    return sentences;
  }

  function buildMarkdown({ title, author, sourceLabel, sourceUrl, durationSeconds, sentences }) {
    if (!Array.isArray(sentences) || sentences.length === 0) throw new Error('NO_SPEECH_TRANSCRIPT');
    const source = cleanText(sourceLabel) || '网页媒体';
    const lines = [`# ${cleanText(title) || `${source}文稿`}`, '', `- 来源：${source}`];
    if (cleanText(author)) lines.push(`- 作者：${cleanText(author)}`);
    if (sourceUrl) lines.push(`- 链接：${sourceUrl}`);
    if (Number.isFinite(durationSeconds) && durationSeconds > 0) {
      lines.push(`- 时长：${formatDuration(durationSeconds)}`);
    }
    lines.push('', '## 口播逐字稿', '');
    sentences.forEach(sentence => {
      const timestamp = Number.isFinite(sentence.beginTimeMs)
        ? `[${formatTimestamp(sentence.beginTimeMs)}] `
        : '';
      lines.push(`${timestamp}${cleanText(sentence.text)}`, '');
    });
    return lines.join('\n').trimEnd();
  }

  return { parseTranscriptionResult, buildMarkdown, formatTimestamp, formatDuration };
});
