(function () {
  'use strict';

  if (window.top !== window) {
    return;
  }
  if (location.hostname !== 'ids.chd.edu.cn') {
    return;
  }
  if (location.pathname.indexOf('/personalInfo/') !== 0) {
    return;
  }
  try {
    chrome.runtime.sendMessage({
      type: 'IDS_AUTHENTICATED_HINT',
      url: location.href
    }, () => {
      void chrome.runtime.lastError;
    });
  } catch (e) {
    // 扩展上下文不可用时忽略。
  }
})();