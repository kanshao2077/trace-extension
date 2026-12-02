(function () {
  'use strict';
  // Inspect the player component's work data only when the extension asks for this work.
  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin || event.data?.type !== 'TRACE_READ_WORK') return;
    const { id, nonce } = event.data;
    if (!/^\d{10,25}$/.test(id) || typeof nonce !== 'string') return;
    const url = new URL(location.href);
    if ((url.searchParams.get('modal_id') || url.pathname.match(/^\/video\/(\d+)/)?.[1]) !== id) return;
    let item;
    for (const el of document.querySelectorAll('video')) {
      for (let node = el; node && !item; node = node.parentElement) {
        const key = Object.keys(node).find(k => k.startsWith('__reactFiber$'));
        let fiber = key && node[key];
        for (let depth = 0; fiber && !item && depth < 40; depth++, fiber = fiber.return) {
          const props = fiber.memoizedProps;
          if (!props) continue;
          for (const obj of [props, props.aweme, props.awemeDetail, props.awemeInfo, props.videoInfo, props.videoData, props.data, props.item, props.itemData, props.data?.awemeInfo, props.data?.aweme_detail]) {
            if (String(obj?.aweme_id ?? obj?.awemeId) === id && obj?.video) { item = obj; break; }
          }
        }
      }
      if (item) break;
    }
    if (!item) {
      for (const script of document.querySelectorAll('script#RENDER_DATA,script[type="application/json"]')) {
        item = TraceDouyin.findItem(TraceDouyin.parseData(script.textContent), id);
        if (item) break;
      }
    }
    if (!item && window._ROUTER_DATA && typeof window._ROUTER_DATA === 'object') {
      item = TraceDouyin.findItem(window._ROUTER_DATA.loaderData, id);
    }
    const tracks = TraceDouyin.candidates(item, id, performance.getEntriesByType('resource').map(r => r.name));
    window.postMessage({ type: 'TRACE_WORK_TRACKS', nonce, id, tracks,
      title: String(item?.desc || '').slice(0, 200), duration: Number(item?.video?.duration) / 1000 }, location.origin);
  });
})();
