(function () {
  const script = document.currentScript;
  const agentId = (script && script.getAttribute('data-agent-id')) || 'default';
  const theme = (script && script.getAttribute('data-theme')) || 'dark';
  const host = document.createElement('div');
  host.id = 'nexaspeech-live-avatar-widget';
  host.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:99999;font-family:system-ui,sans-serif;';
  host.innerHTML =
    '<button type="button" aria-label="Open NexaSpeech Live Avatar" style="background:#0284c7;color:#fff;border:none;border-radius:999px;padding:12px 18px;font-weight:700;cursor:pointer;box-shadow:0 10px 25px rgba(2,132,199,0.35);">' +
    'Live AI Avatar (' + agentId + ')' +
    '</button>';
  host.dataset.theme = theme;
  document.body.appendChild(host);
})();
