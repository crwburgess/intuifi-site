(function () {
  'use strict';
  function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    return legacyCopy(text);
  }
  function legacyCopy(text) {
    return new Promise(function (resolve, reject) {
      var active = document.activeElement, area = document.createElement('textarea');
      area.value = text; area.readOnly = true; area.style.position = 'fixed'; area.style.opacity = '0';
      document.body.appendChild(area); area.select();
      try { if (document.execCommand('copy')) resolve(); else reject(new Error('Copy failed')); }
      catch (err) { reject(err); }
      finally { area.remove(); if (active && active.focus) active.focus(); }
    });
  }
  function event(kind, step) {
    // Count successful copies only; never send prompt text, placeholder values or customer data.
    if (location.hostname !== 'intuifi.io' || !window.goatcounter || typeof window.goatcounter.count !== 'function') return;
    try {
      var canonical = document.querySelector('link[rel="canonical"]');
      var pathname = canonical ? new URL(canonical.href).pathname : location.pathname;
      window.goatcounter.count({path: pathname + '#' + kind + (step ? '-' + step : ''), title: kind === 'intuifi-prompt-copy' ? 'Intuifi prompt copied (article)' : 'Example prompt copied (article)', event: true});
    } catch (err) { /* Analytics must not interfere with copying. */ }
  }
  document.querySelectorAll('[data-guide-copy]').forEach(function (button) {
    var block = button.closest('[data-guide-block]'), full = button.dataset.guideCopy === 'intuifi';
    var pre = block.querySelector('.guide-prompt-text'), status = block.querySelector('[role="status"]');
    if (full && typeof window.IntuifiPrompt !== 'string') return; // Visible fallback link remains available.
    if (!full && !pre) return;
    button.hidden = false;
    var label = button.textContent, timer;
    button.addEventListener('click', function () {
      var value = full ? window.IntuifiPrompt : pre.textContent;
      copy(value).then(function () {
        button.textContent = 'Copied';
        status.textContent = 'Copied. Paste into your AI assistant.';
        event(full ? 'intuifi-prompt-copy' : 'example-prompt-copy', full ? '' : button.dataset.guideCopy);
        clearTimeout(timer);
        timer = setTimeout(function () { button.textContent = label; status.textContent = ''; }, 3000);
      }).catch(function () {
        status.textContent = full ? 'Copy did not work. Open the full prompt using the link below.' : 'Copy did not work. Select the example text and copy it manually.';
      });
    });
  });
})();
