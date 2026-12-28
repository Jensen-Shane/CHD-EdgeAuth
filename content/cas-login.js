(function () {
  'use strict';

  if (window.top !== window) {
    return;
  }
  if (!window.CasAuthCrypto || !window.CasClassify) {
    return;
  }
  if (location.hostname !== 'ids.chd.edu.cn' || !CasClassify.isIdsLoginUrl(location.href)) {
    return;
  }

  let started = false;

  function sendToBackground(message) {
    return new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage(message, (response) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || '' });
            return;
          }
          resolve(response || {});
        });
      } catch (e) {
        resolve({ ok: false, error: 'extension context unavailable' });
      }
    });
  }

  async function probeSession() {
    try {
      const res = await fetch('/personalInfo/common/getUserInfo', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest'
        }
      });
      const text = await res.text();
      return CasClassify.classifyProbeResponse(res.status, text);
    } catch (e) {
      return { status: 'unknown', uid: '' };
    }
  }

  async function checkNeedCaptcha(username) {
    try {
      const url = new URL('/authserver/checkNeedCaptcha.htl', location.origin);
      url.searchParams.set('username', username);
      url.searchParams.set('_', String(Date.now()));
      const res = await fetch(url.href, {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Accept': 'application/json, text/javascript, */*; q=0.01',
          'X-Requested-With': 'XMLHttpRequest'
        }
      });
      if (!res.ok) {
        return false;
      }
      const data = await res.json();
      return !!(data && data.isNeed === true);
    } catch (e) {
      // 预判接口异常不阻断尝试；服务端若要求验证码会在响应中返回对应文案。
      return false;
    }
  }

  async function interpretLoginResponse(res) {
    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      const probe = await probeSession();
      if (probe.status === 'authenticated') {
        return { outcome: 'success', detail: '登录成功', uid: probe.uid };
      }
      if (probe.status === 'unauthenticated') {
        return {
          outcome: 'loginFailed',
          detail: '登录提交后会话未建立，请稍后重试或手动登录',
          uid: ''
        };
      }
      return {
        outcome: 'loginFailed',
        detail: '登录提交后无法确认会话状态，请刷新页面重试',
        uid: ''
      };
    }
    if (res.status === 0) {
      return { outcome: 'networkError', detail: '网络异常，无法连接统一身份认证', uid: '' };
    }
    let html = '';
    try {
      html = await res.text();
    } catch (e) {
      return { outcome: 'networkError', detail: '读取统一身份认证响应失败', uid: '' };
    }
    const classified = CasClassify.classifyLoginHtml(res.url || location.href, html);
    return {
      outcome: classified.outcome,
      detail: classified.detail,
      uid: ''
    };
  }

  async function reportResult(result) {
    await sendToBackground({
      type: 'AUTO_LOGIN_RESULT',
      outcome: result.outcome,
      detail: result.detail || '',
      uid: result.uid || ''
    });
  }

  async function run() {
    if (started) {
      return;
    }
    const form = document.getElementById('pwdFromId');
    if (!form) {
      return;
    }
    started = true;

    const ready = await sendToBackground({
      type: 'LOGIN_PAGE_READY',
      url: location.href
    });
    if (!ready || ready.action !== 'login' ||
      typeof ready.username !== 'string' || typeof ready.password !== 'string') {
      return;
    }

    const username = ready.username;
    const password = ready.password;

    const saltInput = document.getElementById('pwdEncryptSalt');
    const executionInput = document.getElementById('execution');
    const ltInput = document.getElementById('lt');
    const salt = saltInput ? String(saltInput.value || '').trim() : '';
    const execution = executionInput ? String(executionInput.value || '').trim() : '';
    const lt = ltInput ? String(ltInput.value || '').trim() : '';
    if (!salt || !execution) {
      await reportResult({
        outcome: 'loginFailed',
        detail: '登录页表单缺少必要字段，页面可能已更新'
      });
      return;
    }

    const needCaptcha = await checkNeedCaptcha(username);
    if (needCaptcha) {
      await reportResult({
        outcome: 'captcha',
        detail: '需要输入验证码，已暂停自动登录'
      });
      return;
    }

    let encryptedPassword = '';
    try {
      encryptedPassword = await CasAuthCrypto.encryptPassword(password, salt);
    } catch (e) {
      await reportResult({
        outcome: 'loginFailed',
        detail: '密码加密失败，已暂停自动登录'
      });
      return;
    }

    const params = new URLSearchParams();
    params.set('username', username);
    params.set('password', encryptedPassword);
    params.set('captcha', '');
    params.set('lt', lt);
    params.set('dllt', 'generalLogin');
    params.set('cllt', 'userNameLogin');
    params.set('execution', execution);
    params.set('_eventId', 'submit');
    if (ready.rememberMe !== false) {
      params.set('rememberMe', 'true');
    }

    let actionUrl = '/authserver/login';
    try {
      const rawAction = form.getAttribute('action');
      actionUrl = new URL(rawAction || '/authserver/login', location.href).href;
    } catch (e) {
      actionUrl = new URL('/authserver/login', location.origin).href;
    }

    let response;
    try {
      response = await fetch(actionUrl, {
        method: 'POST',
        credentials: 'include',
        redirect: 'manual',
        cache: 'no-store',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8'
        },
        body: params.toString()
      });
    } catch (e) {
      await reportResult({
        outcome: 'networkError',
        detail: '网络异常，无法连接统一身份认证'
      });
      return;
    }

    const result = await interpretLoginResponse(response);
    await reportResult(result);
    if (result.outcome === 'success') {
      const target = CasClassify.resolvePostLoginTarget(location.href);
      location.replace(target);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      void run();
    }, { once: true });
  } else {
    void run();
  }
})();