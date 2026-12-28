(function () {
  'use strict';

  if (window.top !== window) {
    return;
  }
  try {
    chrome.runtime.sendMessage({ type: 'MANUAL_LOGOUT' }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {
    // 扩展上下文不可用时忽略。
  }
})();