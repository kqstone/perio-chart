// Runs in the page world (injected by content.js) because the Vue
// component instance (__vue__) is not visible from the isolated
// content-script world. On request it reads the clicked card's
// $props.card and posts back only the fields the desktop app needs.
// No ID-card number exists in this object; content.js reads it from
// the left patient-info panel after selecting the patient.
(function () {
  'use strict';
  if (window.__perioBridgeInstalled) return;
  window.__perioBridgeInstalled = true;

  var FIELDS = ['patientName', 'icCardNo', 'telephone', 'sex', 'remark', 'returnVisitState'];

  window.addEventListener('message', function (event) {
    if (event.source !== window) return;
    var data = event.data;
    if (!data || data.type !== 'perio:read-card' || !data.requestId) return;
    var cardEl = document.querySelector('[data-perio-request="' + data.requestId + '"]');
    var result = {};
    try {
      var vm = cardEl && cardEl.__vue__;
      var card = (vm && vm.$props && vm.$props.card) || {};
      FIELDS.forEach(function (field) {
        var value = card[field];
        result[field] = value == null ? '' : String(value);
      });
    } catch (err) {
      result = {};
    }
    window.postMessage(
      { type: 'perio:card-data', requestId: data.requestId, card: result },
      (window.location.origin && window.location.origin !== 'null' ? window.location.origin : '*')
    );
  });
})();
