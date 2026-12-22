// Perio Chart hospital queue helper (360 / Chromium, Manifest V2).
// Injects a 牙周表 button into every patient card (.item-card) on the
// hospital queue page and, on click, opens the local desktop app via
// the periochart:// protocol. Patient data goes only to the local
// desktop app through that protocol URL; nothing is uploaded.
(function () {
  'use strict';
  if (window.__perioContentInstalled) return;
  window.__perioContentInstalled = true;

  var BUTTON_CLASS = 'perio-open-btn';
  var pending = {}; // requestId -> { cardEl, timer }

  function injectBridge() {
    if (document.querySelector('script[data-perio-bridge]')) return;
    var script = document.createElement('script');
    script.src = chrome.runtime.getURL('page-bridge.js');
    script.dataset.perioBridge = '1';
    (document.head || document.documentElement).appendChild(script);
  }

  function injectStyle() {
    if (document.getElementById('perio-open-style')) return;
    var style = document.createElement('style');
    style.id = 'perio-open-style';
    style.textContent =
      '.' + BUTTON_CLASS + '{position:absolute;right:6px;bottom:26px;z-index:20;' +
      'padding:2px 10px;border:1px solid #0d9488;border-radius:999px;' +
      'background:#0d9488;color:#fff;font-size:12px;line-height:18px;cursor:pointer;' +
      'box-shadow:0 1px 4px rgba(0,0,0,.25)}' +
      '.' + BUTTON_CLASS + ':hover{background:#0f766e}';
    (document.head || document.documentElement).appendChild(style);
  }

  function openDesktop(card) {
    var params = new URLSearchParams();
    if (card.icCardNo) params.set('card', card.icCardNo);
    if (card.patientName) params.set('name', card.patientName);
    if (card.telephone) params.set('phone', card.telephone);
    if (card.sex) params.set('sex', card.sex);
    if (card.remark) params.set('remark', card.remark);
    if (card.returnVisitState) params.set('visit', card.returnVisitState);
    var url = 'periochart://open?' + params.toString();
    // Hidden iframe triggers the external protocol without navigating
    // the queue page or touching its hash route.
    var frame = document.createElement('iframe');
    frame.style.display = 'none';
    frame.src = url;
    document.body.appendChild(frame);
    window.setTimeout(function () { frame.remove(); }, 1000);
  }

  function fallbackFromDom(cardEl) {
    // If the Vue instance is unreachable, at least carry the name shown
    // on the card; the desktop app then prompts for the card number.
    var nameEl = cardEl.querySelector('.doctor .name, .name');
    return { patientName: nameEl ? nameEl.textContent.trim() : '' };
  }

  function requestCard(cardEl) {
    var requestId = 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    cardEl.setAttribute('data-perio-request', requestId);
    pending[requestId] = {
      cardEl: cardEl,
      timer: window.setTimeout(function () {
        delete pending[requestId];
        cardEl.removeAttribute('data-perio-request');
        openDesktop(fallbackFromDom(cardEl));
      }, 800),
    };
    window.postMessage({ type: 'perio:read-card', requestId: requestId }, (window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*'));
  }

  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    var data = event.data;
    if (!data || data.type !== 'perio:card-data' || !pending[data.requestId]) return;
    var entry = pending[data.requestId];
    delete pending[data.requestId];
    window.clearTimeout(entry.timer);
    entry.cardEl.removeAttribute('data-perio-request');
    var card = data.card || {};
    if (!card.patientName && !card.icCardNo) card = fallbackFromDom(entry.cardEl);
    openDesktop(card);
  });

  function addButton(cardEl) {
    if (cardEl.querySelector(':scope > .' + BUTTON_CLASS)) return;
    if (window.getComputedStyle(cardEl).position === 'static') {
      cardEl.style.position = 'relative';
    }
    var button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    button.textContent = '牙周表';
    button.title = '在 Perio Chart 中打开该患者';
    button.addEventListener('click', function (event) {
      // Never trigger the card's own select/queue behaviour.
      event.stopPropagation();
      event.preventDefault();
      requestCard(cardEl);
    });
    cardEl.appendChild(button);
  }

  function scan() {
    var cards = document.querySelectorAll('.info_item .item-card');
    for (var i = 0; i < cards.length; i += 1) addButton(cards[i]);
  }

  injectBridge();
  injectStyle();
  scan();
  // The queue re-renders on refresh/date change/call-next; watch the
  // whole document (cheap: scan only adds missing buttons).
  var observer = new MutationObserver(function () { scan(); });
  observer.observe(document.documentElement, { childList: true, subtree: true });
})();
