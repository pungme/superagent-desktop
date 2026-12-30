// Best-effort click attribution. Never delay or replace the direct installer link.
(() => {
  const endpoint = 'https://superagent-downloads.superagent-relay.workers.dev/click';
  function track(event) {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const link = event.target instanceof Element && event.target.closest('a[data-download-placement]');
    if (!link) return;
    const platform = link.href.endsWith('/SuperAgent.dmg') ? 'mac'
      : link.href.endsWith('/SuperAgent-Setup.exe') ? 'windows' : null;
    if (!platform) return;
    const body = JSON.stringify({ platform, placement: link.dataset.downloadPlacement });
    try {
      if (navigator.sendBeacon && navigator.sendBeacon(endpoint, body)) return;
    } catch { /* A denied beacon must not prevent the download. */ }
    try {
      void fetch(endpoint, { method: 'POST', body, keepalive: true, credentials: 'omit', referrerPolicy: 'no-referrer' }).catch(() => {});
    } catch { /* Downloads also work offline or with analytics blocked. */ }
  }
  document.addEventListener('click', track);
  document.addEventListener('auxclick', track);
})();
