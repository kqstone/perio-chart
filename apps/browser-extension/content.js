// Perio Chart hospital queue helper (360 / Chromium, Manifest V2).
// Injects a PerioChart icon button (top-right, title 牙周表) into every patient card (.item-card) on the
// hospital queue page and, on click, opens the local desktop app via
// the periochart:// protocol. Patient data goes only to the local
// desktop app through that protocol URL; nothing is uploaded.
(function () {
  'use strict';
  if (window.__perioContentInstalled) return;
  window.__perioContentInstalled = true;

  var BUTTON_CLASS = 'perio-open-btn';
  var ICON_URL = 'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%20512%20512%22%20width%3D%22512%22%20height%3D%22512%22%3E%20%3Cdefs%3E%20%3ClinearGradient%20id%3D%22markTealGrad%22%20x1%3D%2215%25%22%20y1%3D%2215%25%22%20x2%3D%2285%25%22%20y2%3D%2285%25%22%3E%20%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%2314B8A6%22%2F%3E%20%3Cstop%20offset%3D%2245%25%22%20stop-color%3D%22%230D8280%22%2F%3E%20%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23085453%22%2F%3E%20%3C%2FlinearGradient%3E%20%3ClinearGradient%20id%3D%22markBadgeGrad%22%20x1%3D%2220%25%22%20y1%3D%2220%25%22%20x2%3D%2280%25%22%20y2%3D%2280%25%22%3E%20%3Cstop%20offset%3D%220%25%22%20stop-color%3D%22%2314B8A6%22%2F%3E%20%3Cstop%20offset%3D%22100%25%22%20stop-color%3D%22%23096664%22%2F%3E%20%3C%2FlinearGradient%3E%20%3C%2Fdefs%3E%20%3Ccircle%20cx%3D%22252.95%22%20cy%3D%22250.39%22%20r%3D%22228.78%22%20fill%3D%22url%28%23markTealGrad%29%22%2F%3E%20%3Cpath%20d%3D%22M%20252.950%20275.867%20C%20255.821%20275.867%2C%20261.901%20254.418%2C%20263.396%20251.275%20C%20274.521%20227.901%2C%20287.033%20205.652%2C%20304.693%20186.309%20C%20326.843%20162.046%2C%20356.714%20141.444%2C%20390.694%20141.448%20C%20418.877%20141.451%2C%20443.340%20158.513%2C%20458.299%20181.508%20C%20474.895%20207.018%2C%20476.977%20240.292%2C%20474.574%20270.726%20C%20472.310%20299.398%2C%20462.577%20332.141%2C%20448.500%20356.895%20C%20431.005%20387.659%2C%20406.222%20415.272%2C%20375.887%20434.531%20C%20353.068%20449.018%2C%20331.741%20457.962%2C%20306.683%20465.446%20C%20298.532%20467.880%2C%20281.797%20472.555%2C%20273.560%20471.758%20C%20263.310%20470.766%2C%20259.837%20441.707%2C%20252.950%20441.707%20C%20246.062%20441.707%2C%20242.590%20470.766%2C%20232.340%20471.758%20C%20224.102%20472.555%2C%20207.367%20467.880%2C%20199.216%20465.446%20C%20174.158%20457.962%2C%20152.831%20449.018%2C%20130.012%20434.531%20C%2099.677%20415.272%2C%2074.895%20387.659%2C%2057.400%20356.895%20C%2043.323%20332.141%2C%2033.590%20299.398%2C%2031.326%20270.726%20C%2028.922%20240.292%2C%2031.004%20207.018%2C%2047.600%20181.508%20C%2062.559%20158.513%2C%2087.023%20141.451%2C%20115.205%20141.448%20C%20149.186%20141.444%2C%20179.056%20162.046%2C%20201.207%20186.309%20C%20218.866%20205.652%2C%20231.379%20227.901%2C%20242.503%20251.275%20C%20243.999%20254.418%2C%20250.078%20275.867%2C%20252.950%20275.867%20Z%22%20fill%3D%22%23FFFFFF%22%2F%3E%20%3Ccircle%20cx%3D%22380%22%20cy%3D%22380%22%20r%3D%2277%22%20fill%3D%22url%28%23markBadgeGrad%29%22%20stroke%3D%22%23FFFFFF%22%20stroke-width%3D%2212%22%2F%3E%20%3Cg%20stroke%3D%22%23FFFFFF%22%20stroke-width%3D%227%22%20fill%3D%22none%22%3E%20%3Crect%20x%3D%22336%22%20y%3D%22336%22%20width%3D%2288%22%20height%3D%2288%22%20rx%3D%228%22%2F%3E%20%3Cline%20x1%3D%22365%22%20y1%3D%22336%22%20x2%3D%22365%22%20y2%3D%22424%22%2F%3E%20%3Cline%20x1%3D%22395%22%20y1%3D%22336%22%20x2%3D%22395%22%20y2%3D%22424%22%2F%3E%20%3Cline%20x1%3D%22336%22%20y1%3D%22365%22%20x2%3D%22424%22%20y2%3D%22365%22%2F%3E%20%3Cline%20x1%3D%22336%22%20y1%3D%22395%22%20x2%3D%22424%22%20y2%3D%22395%22%2F%3E%20%3C%2Fg%3E%20%3Cpolyline%20points%3D%22344%2C404%20366%2C380%20386%2C392%20416%2C352%22%20fill%3D%22none%22%20stroke%3D%22%23F87171%22%20stroke-width%3D%2211%22%20stroke-linecap%3D%22round%22%20stroke-linejoin%3D%22round%22%2F%3E%20%3C%2Fsvg%3E';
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
      '.' + BUTTON_CLASS + '{position:absolute;right:14px;top:4px;z-index:20;' +
      'width:22px;height:22px;padding:0;border:none;border-radius:50%;' +
      'background:transparent;cursor:pointer;line-height:0;' +
      'box-shadow:0 1px 3px rgba(0,0,0,.25)}' +
      '.' + BUTTON_CLASS + ' img{width:22px;height:22px;display:block;pointer-events:none}' +
      '.' + BUTTON_CLASS + ':hover{transform:scale(1.12)}';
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
    if (card.idCard) params.set('idCard', card.idCard);
    var url = 'periochart://open?' + params.toString();
    // Hidden iframe triggers the external protocol without navigating
    // the queue page or touching its hash route.
    var frame = document.createElement('iframe');
    frame.style.display = 'none';
    frame.src = url;
    document.body.appendChild(frame);
    window.setTimeout(function () { frame.remove(); }, 1000);
  }

  // The ID card number is not in the card object; it only appears in
  // the left patient-info panel once the patient is selected. Read it
  // from there (never logged, only sent to the local desktop app).
  function readLeftPanel() {
    var result = { name: '', card: '', idCard: '' };
    var rows = document.querySelectorAll('.patient-info .info-column');
    for (var i = 0; i < rows.length; i += 1) {
      var row = rows[i];
      // Labels are padded with fullwidth spaces for alignment
      // (姓　　名： / 卡　　号：), so strip ALL whitespace before
      // matching the label, or 姓名/卡号 never match and the panel
      // is judged a different patient forever.
      var compact = (row.textContent || '').replace(/[\s\u3000]+/g, '');
      var labelEl = row.querySelector('.info-column-left');
      var label = labelEl
        ? (labelEl.textContent || '').replace(/[\s\u3000*：:]+/g, '')
        : '';
      var rightEl = row.querySelector('.info-column-right');
      var input = row.querySelector('input, textarea, select');
      var value = input && input.value ? String(input.value).trim() : '';
      if (!value && rightEl) {
        value = (rightEl.textContent || '').replace(/\s+/g, ' ').trim();
      }
      if (!value) {
        value = compact
          .replace(/^\*?(姓名|卡号|身份证号|联系电话|余额|下次预约时间?)[:：]?/, '')
          .trim();
      }
      if (label === '身份证号' || /^身份证/.test(compact)) {
        var match = value.match(/\d{17}[\dXx]|\d{15}/);
        result.idCard = match ? match[0].toUpperCase() : '';
      } else if (label === '卡号' || /卡号/.test(label)) {
        result.card = value;
      } else if (label === '姓名' || /姓名/.test(label)) {
        result.name = value;
      }
    }
    return result;
  }

  function normalizeCardNo(value) {
    return String(value || '').replace(/[\s\-]/g, '').toUpperCase();
  }

  function leftPanelMatches(card, left) {
    var cardNo = normalizeCardNo(card.icCardNo);
    var leftCardNo = normalizeCardNo(left.card);
    if (cardNo && leftCardNo && cardNo === leftCardNo) return true;
    // The left card number is an el-select whose input value may be a
    // display label rather than the raw card number; fall back to an
    // exact name match when the card numbers do not conflict as plain
    // digit strings (guards against taking another patient's ID).
    if (card.patientName && left.name && left.name === card.patientName) {
      var bothDigits = /^\d+$/.test(cardNo) && /^\d+$/.test(leftCardNo);
      if (!bothDigits) return true;
      // Same number modulo leading zeros / prefix-suffix display.
      var stripZeros = function (s) { return s.replace(/^0+/, '') || '0'; };
      if (stripZeros(cardNo) === stripZeros(leftCardNo)) return true;
      if (cardNo.indexOf(leftCardNo) !== -1 || leftCardNo.indexOf(cardNo) !== -1) return true;
    }
    return false;
  }

  function openWithIdCard(card, cardEl) {
    var left = readLeftPanel();
    if (leftPanelMatches(card, left) && left.idCard) {
      card.idCard = left.idCard;
      openDesktop(card);
      return;
    }
    // Select the patient programmatically so the left panel fills in,
    // then poll until it shows this patient (name / card match).
    try { cardEl.click(); } catch (err) { /* fall through to timeout */ }
    var tries = 0;
    var timer = window.setInterval(function () {
      tries += 1;
      var panel = readLeftPanel();
      if (leftPanelMatches(card, panel) && panel.idCard) {
        window.clearInterval(timer);
        card.idCard = panel.idCard;
        openDesktop(card);
      } else if (tries >= 50) { // up to 5s: intranet panel fill can be slow
        window.clearInterval(timer);
        openDesktop(card); // no ID card readable; desktop prompts by hand
      }
    }, 100);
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
        openWithIdCard(fallbackFromDom(cardEl), cardEl);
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
    openWithIdCard(card, entry.cardEl);
  });

  function addButton(cardEl) {
    if (cardEl.querySelector(':scope > .' + BUTTON_CLASS)) return;
    if (window.getComputedStyle(cardEl).position === 'static') {
      cardEl.style.position = 'relative';
    }
    var button = document.createElement('button');
    button.type = 'button';
    button.className = BUTTON_CLASS;
    var icon = document.createElement('img');
    icon.src = ICON_URL;
    icon.alt = '';
    button.appendChild(icon);
    button.title = '牙周表';
    button.setAttribute('aria-label', '牙周表');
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
