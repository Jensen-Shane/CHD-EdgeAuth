(function (root) {
  'use strict';

  const WRONG_CREDENTIAL_MARKERS = [
    '密码错误',
    '用户名或密码错误',
    '用户名密码有误',
    '用户名或密码有误',
    '密码有误',
    '非常用账号',
    '该账号异常',
    '登录失败'
  ];

  const CAPTCHA_MARKERS = [
    '验证码不能为空',
    '请输入正确验证码',
    '验证码错误',
    '验证码不正确',
    '验证码已失效',
    '请完成滑块验证',
    '滑块验证'
  ];

  const AUTH_PAGE_MARKERS = [
    'authserver/login',
    'cas login',
    'protocol/openid-connect',
    '统一身份认证',
    '未登录',
    '请先登录',
    '登录已失效',
    '登录过期',
    'pwdfromid'
  ];

  function containsAny(text, markers) {
    for (const marker of markers) {
      if (text.indexOf(marker) >= 0) {
        return true;
      }
    }
    return false;
  }

  function isIdsLoginUrl(urlString) {
    try {
      const u = new URL(urlString);
      return u.hostname === 'ids.chd.edu.cn' && u.pathname.indexOf('/authserver/login') === 0;
    } catch (e) {
      return false;
    }
  }

  function isSchoolHost(urlString) {
    try {
      const host = new URL(urlString).hostname.toLowerCase();
      return host === 'chd.edu.cn' || host.endsWith('.chd.edu.cn');
    } catch (e) {
      return false;
    }
  }

  function isLogoutUrl(urlString) {
    try {
      const u = new URL(urlString);
      if (!isSchoolHost(u.href)) {
        return false;
      }
      return /(?:logout|loginout|signout|caslogout)/i.test(u.pathname);
    } catch (e) {
      return false;
    }
  }

  function hasLoginForm(html) {
    return html.indexOf('pwdFromId') >= 0 ||
      html.indexOf('loginViewDiv') >= 0 ||
      html.indexOf('login_submit') >= 0;
  }

  function classifyLoginHtml(finalUrl, html) {
    const text = String(html || '');
    const lower = text.toLowerCase();

    if (containsAny(text, WRONG_CREDENTIAL_MARKERS)) {
      return {
        outcome: 'invalidCredential',
        detail: '学号或密码可能错误，请在扩展弹窗中更新凭据后重试'
      };
    }
    if (containsAny(text, CAPTCHA_MARKERS)) {
      return {
        outcome: 'captcha',
        detail: '需要输入验证码，已暂停自动登录'
      };
    }
    if (!isIdsLoginUrl(finalUrl)) {
      return { outcome: 'success', detail: '登录成功' };
    }
    if (lower.indexOf('pwdfromid') >= 0 || lower.indexOf('loginviewdiv') >= 0 ||
      lower.indexOf('login_submit') >= 0) {
      return {
        outcome: 'loginFailed',
        detail: '统一身份认证未通过，请检查账号状态或稍后重试'
      };
    }
    return {
      outcome: 'loginFailed',
      detail: '登录结果无法识别，已暂停自动登录'
    };
  }

  function classifyProbeResponse(statusCode, body) {
    if (statusCode === 0 || statusCode >= 400) {
      return { status: 'unknown', uid: '' };
    }
    const text = String(body || '').trim();
    if (!text) {
      return { status: 'unknown', uid: '' };
    }
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') {
        const code = parsed.code === undefined || parsed.code === null ? '' : String(parsed.code);
        const message = parsed.message === undefined || parsed.message === null
          ? '' : String(parsed.message);
        const datas = parsed.datas;
        if (code === '0' && message.toUpperCase() === 'SUCCESS' &&
          datas !== undefined && datas !== null && typeof datas === 'object') {
          const uid = datas.uid === undefined || datas.uid === null
            ? '' : String(datas.uid).trim();
          if (uid.length > 0) {
            return { status: 'authenticated', uid: uid };
          }
        }
        const rawMessage = message || String(parsed.msg || parsed.errmsg || '');
        const lowerMessage = rawMessage.toLowerCase();
        if (containsAny(lowerMessage, [
          'login', 'session', 'credential', 'token', '登录', '未登录', '认证', '凭证', '无权限', '无权', '权限不足'
        ])) {
          return { status: 'unauthenticated', uid: '' };
        }
        return { status: 'unknown', uid: '' };
      }
    } catch (e) {
      // 非 JSON 时按页面文案继续判断。
    }
    const lower = text.toLowerCase();
    if (containsAny(lower, AUTH_PAGE_MARKERS)) {
      return { status: 'unauthenticated', uid: '' };
    }
    return { status: 'unknown', uid: '' };
  }

  function resolvePostLoginTarget(href) {
    const u = new URL(href);
    const service = u.searchParams.get('service');
    if (service && service.trim().length > 0) {
      // 重新打开带 service 的登录地址，由 CAS 使用新会话签发票据并跳回原系统。
      return u.href;
    }
    return new URL('/authserver/index.do', u.origin).href;
  }

  root.CasClassify = {
    WRONG_CREDENTIAL_MARKERS,
    CAPTCHA_MARKERS,
    containsAny,
    isIdsLoginUrl,
    isSchoolHost,
    isLogoutUrl,
    hasLoginForm,
    classifyLoginHtml,
    classifyProbeResponse,
    resolvePostLoginTarget
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);