(function (root) {
  'use strict';

  const DEFAULT_STATE = {
    enabled: true,
    vault: null,
    pausedReason: null,
    lastError: '',
    lastOutcome: '',
    lastLoginAt: 0,
    lastAttemptAt: 0,
    lastStatus: 'unknown',
    lastStatusAt: 0
  };

  function normalizeState(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    return {
      enabled: src.enabled !== false,
      vault: src.vault || null,
      pausedReason: typeof src.pausedReason === 'string' && src.pausedReason ? src.pausedReason : null,
      lastError: typeof src.lastError === 'string' ? src.lastError : '',
      lastOutcome: typeof src.lastOutcome === 'string' ? src.lastOutcome : '',
      lastLoginAt: Number.isFinite(src.lastLoginAt) ? src.lastLoginAt : 0,
      lastAttemptAt: Number.isFinite(src.lastAttemptAt) ? src.lastAttemptAt : 0,
      lastStatus: typeof src.lastStatus === 'string' && src.lastStatus ? src.lastStatus : 'unknown',
      lastStatusAt: Number.isFinite(src.lastStatusAt) ? src.lastStatusAt : 0
    };
  }

  function canAutoLogin(state, hasVault) {
    if (!state || !state.enabled) {
      return { ok: false, reason: 'disabled' };
    }
    if (state.pausedReason) {
      return { ok: false, reason: state.pausedReason };
    }
    if (!hasVault) {
      return { ok: false, reason: 'noCredentials' };
    }
    return { ok: true, reason: '' };
  }

  function applyLoginOutcome(state, outcome, detail, now) {
    const ts = now || Date.now();
    if (outcome === 'success') {
      return Object.assign({}, state, {
        pausedReason: null,
        lastError: '',
        lastOutcome: 'success',
        lastLoginAt: ts,
        lastAttemptAt: ts,
        lastStatus: 'authenticated',
        lastStatusAt: ts
      });
    }
    const allowed = [
      'captcha',
      'invalidCredential',
      'networkError',
      'loginFailed'
    ];
    const reason = allowed.indexOf(outcome) >= 0 ? outcome : 'loginFailed';
    return Object.assign({}, state, {
      pausedReason: reason,
      lastError: detail || '自动登录失败，已暂停',
      lastOutcome: 'failed',
      lastAttemptAt: ts
    });
  }

  function applyManualLogout(state, now) {
    const ts = now || Date.now();
    return Object.assign({}, state, {
      enabled: false,
      pausedReason: 'logout',
      lastError: '检测到主动退出登录，自动登录已暂停',
      lastOutcome: 'logout',
      lastStatus: 'unauthenticated',
      lastStatusAt: ts
    });
  }

  function applyAuthenticatedProbe(state, now) {
    const ts = now || Date.now();
    const next = Object.assign({}, state, {
      lastStatus: 'authenticated',
      lastStatusAt: ts
    });
    if (state.pausedReason) {
      next.pausedReason = null;
      next.lastError = '';
      next.lastOutcome = 'manual';
      next.lastLoginAt = ts;
      if (state.pausedReason === 'logout') {
        next.enabled = true;
      }
    }
    return next;
  }

  function applyUnauthenticatedProbe(state, now) {
    const ts = now || Date.now();
    return Object.assign({}, state, {
      lastStatus: 'unauthenticated',
      lastStatusAt: ts
    });
  }

  function applySetEnabled(state, enabled) {
    return Object.assign({}, state, {
      enabled: !!enabled,
      pausedReason: null,
      lastError: ''
    });
  }

  function applyRetry(state) {
    return Object.assign({}, state, {
      enabled: true,
      pausedReason: null,
      lastError: '',
      lastOutcome: ''
    });
  }

  function applyCredentialsSaved(state) {
    const wasLogoutPause = state.pausedReason === 'logout';
    return Object.assign({}, state, {
      enabled: wasLogoutPause ? true : state.enabled,
      pausedReason: null,
      lastError: '',
      lastOutcome: ''
    });
  }

  function applyCredentialsCleared(state) {
    return Object.assign({}, state, {
      vault: null,
      pausedReason: null,
      lastError: '',
      lastOutcome: ''
    });
  }

  root.CasPolicy = {
    DEFAULT_STATE,
    normalizeState,
    canAutoLogin,
    applyLoginOutcome,
    applyManualLogout,
    applyAuthenticatedProbe,
    applyUnauthenticatedProbe,
    applySetEnabled,
    applyRetry,
    applyCredentialsSaved,
    applyCredentialsCleared
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);