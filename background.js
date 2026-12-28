'use strict';

importScripts(
  'lib/cas-crypto.js',
  'lib/cas-classify.js',
  'lib/vault.js',
  'lib/policy.js'
);

const VAULT_DB_NAME = 'chd-auth-vault';
const VAULT_STORE_NAME = 'keys';
const VAULT_KEY_ID = 'vault-key';
const STATE_KEYS = [
  'enabled',
  'vault',
  'pausedReason',
  'lastError',
  'lastOutcome',
  'lastLoginAt',
  'lastAttemptAt',
  'lastStatus',
  'lastStatusAt'
];

let stateCache = null;
let mutationChain = Promise.resolve();
let idbPromise = null;
let probePromise = null;
let activeAttempt = null;
const attemptedDocuments = new Set();

function openVaultDb() {
  if (!idbPromise) {
    idbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(VAULT_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VAULT_STORE_NAME)) {
          db.createObjectStore(VAULT_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IndexedDB open failed'));
    });
  }
  return idbPromise;
}

async function readVaultKey() {
  const db = await openVaultDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE_NAME, 'readonly');
    const req = tx.objectStore(VAULT_STORE_NAME).get(VAULT_KEY_ID);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error || new Error('read key failed'));
  });
}

async function getOrCreateVaultKey() {
  const existing = await readVaultKey();
  if (existing) {
    return existing;
  }
  const key = await CasVault.generateVaultKey();
  const db = await openVaultDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
    tx.objectStore(VAULT_STORE_NAME).put(key, VAULT_KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('save key failed'));
    tx.onabort = () => reject(tx.error || new Error('save key aborted'));
  });
  return key;
}

async function deleteVaultKey() {
  const db = await openVaultDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(VAULT_STORE_NAME, 'readwrite');
    tx.objectStore(VAULT_STORE_NAME).delete(VAULT_KEY_ID);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('delete key failed'));
    tx.onabort = () => reject(tx.error || new Error('delete key aborted'));
  });
}

async function loadState() {
  if (stateCache) {
    return stateCache;
  }
  const raw = await chrome.storage.local.get(null);
  stateCache = CasPolicy.normalizeState(raw);
  return stateCache;
}

function mutateState(mutator) {
  const run = async () => {
    const base = await loadState();
    const next = mutator(base) || base;
    const patch = {};
    for (const key of STATE_KEYS) {
      if (next[key] !== base[key]) {
        patch[key] = next[key];
      }
    }
    if (Object.keys(patch).length === 0) {
      return stateCache;
    }
    stateCache = Object.assign({}, base, patch);
    if (Object.prototype.hasOwnProperty.call(patch, 'vault') && patch.vault === null) {
      const toSet = Object.assign({}, patch);
      delete toSet.vault;
      if (Object.keys(toSet).length > 0) {
        await chrome.storage.local.set(toSet);
      }
      await chrome.storage.local.remove('vault');
    } else {
      await chrome.storage.local.set(patch);
    }
    return stateCache;
  };
  mutationChain = mutationChain.then(run, run);
  return mutationChain;
}

async function readCredential() {
  const state = await loadState();
  if (!state.vault) {
    return null;
  }
  const key = await readVaultKey();
  if (!key) {
    throw new Error('vault key missing');
  }
  const data = await CasVault.decryptJson(key, state.vault);
  if (!data || typeof data.username !== 'string' || typeof data.password !== 'string') {
    throw new Error('invalid credential payload');
  }
  return { username: data.username, password: data.password };
}

async function saveCredential(username, password) {
  const key = await getOrCreateVaultKey();
  const vault = await CasVault.encryptJson(key, { username, password });
  stateCache = Object.assign({}, await loadState(), { vault });
  await chrome.storage.local.set({ vault });
}

async function clearCredential() {
  await chrome.storage.local.remove('vault');
  if (stateCache) {
    stateCache.vault = null;
  }
  try {
    await deleteVaultKey();
  } catch (e) {
    // 即使密钥删除失败，密文删除后也已无法恢复出凭据。
  }
}

async function buildPublicState() {
  const state = await loadState();
  let username = '';
  if (state.vault) {
    try {
      const credential = await readCredential();
      if (credential) {
        username = credential.username;
      }
    } catch (e) {
      username = '';
    }
  }
  return {
    enabled: state.enabled,
    hasCredentials: !!state.vault,
    username,
    pausedReason: state.pausedReason,
    lastError: state.lastError,
    lastOutcome: state.lastOutcome,
    lastLoginAt: state.lastLoginAt,
    lastAttemptAt: state.lastAttemptAt,
    status: activeAttempt ? 'loggingIn' : state.lastStatus,
    statusCheckedAt: state.lastStatusAt,
    loggingIn: !!activeAttempt
  };
}

async function notifyStateChanged() {
  try {
    const state = await buildPublicState();
    await chrome.runtime.sendMessage({ type: 'STATE_CHANGED', state });
  } catch (e) {
    // 弹窗未打开时没有接收方，忽略即可。
  }
}

async function updateBadge() {
  const state = await loadState();
  let text = '';
  if (activeAttempt) {
    text = '…';
  } else if (state.pausedReason) {
    text = '!';
  }
  try {
    await chrome.action.setBadgeBackgroundColor({
      color: state.pausedReason ? '#c2410c' : '#2563eb'
    });
    await chrome.action.setBadgeText({ text });
  } catch (e) {
    // 某些环境不支持徽标时不影响主流程。
  }
}

async function probeStatus() {
  if (probePromise) {
    return probePromise;
  }
  probePromise = (async () => {
    try {
      const res = await fetch('https://ids.chd.edu.cn/personalInfo/common/getUserInfo', {
        method: 'GET',
        credentials: 'include',
        cache: 'no-store',
        headers: {
          'Accept': 'application/json, text/plain, */*',
          'X-Requested-With': 'XMLHttpRequest'
        }
      });
      const text = await res.text();
      const result = CasClassify.classifyProbeResponse(res.status, text);
      if (result.status === 'authenticated') {
        await mutateState((state) => CasPolicy.applyAuthenticatedProbe(state, Date.now()));
      } else if (result.status === 'unauthenticated') {
        await mutateState((state) => CasPolicy.applyUnauthenticatedProbe(state, Date.now()));
      }
      await updateBadge();
      await notifyStateChanged();
      return result;
    } catch (e) {
      return { status: 'unknown', uid: '' };
    } finally {
      probePromise = null;
    }
  })();
  return probePromise;
}

async function markManualLogout() {
  const state = await loadState();
  if (state.pausedReason === 'logout' && state.enabled === false) {
    return;
  }
  activeAttempt = null;
  await mutateState((current) => CasPolicy.applyManualLogout(current, Date.now()));
  await updateBadge();
  await notifyStateChanged();
}

async function handleManualLoginRedirect() {
  await mutateState((state) => CasPolicy.applyAuthenticatedProbe(state, Date.now()));
  await updateBadge();
  await notifyStateChanged();
}

function isExtensionPageSender(sender) {
  return !!(sender && sender.id === chrome.runtime.id &&
    typeof sender.url === 'string' &&
    sender.url.indexOf(`chrome-extension://${chrome.runtime.id}/`) === 0);
}

function isLoginSender(sender) {
  return !!(sender && sender.id === chrome.runtime.id && sender.tab &&
    typeof sender.tab.id === 'number' && sender.frameId === 0 &&
    sender.url && CasClassify.isIdsLoginUrl(sender.url));
}

function documentKey(sender) {
  return `${sender.tab.id}:${sender.documentId || sender.url}`;
}

function rememberDocument(key) {
  attemptedDocuments.add(key);
  if (attemptedDocuments.size > 80) {
    const first = attemptedDocuments.values().next().value;
    attemptedDocuments.delete(first);
  }
}

async function handleLoginPageReady(sender) {
  if (!isLoginSender(sender)) {
    return { action: 'none', reason: 'invalidSender' };
  }
  const state = await loadState();
  if (activeAttempt) {
    return { action: 'none', reason: 'busy' };
  }
  const key = documentKey(sender);
  if (attemptedDocuments.has(key)) {
    return { action: 'none', reason: 'alreadyAttempted' };
  }
  const eligibility = CasPolicy.canAutoLogin(state, !!state.vault);
  if (!eligibility.ok) {
    return {
      action: 'none',
      reason: eligibility.reason,
      message: state.lastError
    };
  }

  attemptedDocuments.add(key);
  const attempt = {
    tabId: sender.tab.id,
    documentId: sender.documentId || '',
    docKey: key,
    startedAt: Date.now()
  };
  activeAttempt = attempt;

  let credential = null;
  try {
    credential = await readCredential();
  } catch (e) {
    activeAttempt = null;
    await mutateState((current) => Object.assign({}, current, {
      pausedReason: 'vaultError',
      lastError: '本地凭据无法解密，请在扩展弹窗中重新保存学号密码',
      lastOutcome: 'failed',
      lastAttemptAt: Date.now()
    }));
    await updateBadge();
    await notifyStateChanged();
    return {
      action: 'none',
      reason: 'vaultError',
      message: '本地凭据无法解密'
    };
  }

  if (!credential) {
    activeAttempt = null;
    rememberDocument(key);
    return { action: 'none', reason: 'noCredentials' };
  }

  await mutateState((current) => Object.assign({}, current, {
    lastAttemptAt: Date.now(),
    lastError: ''
  }));
  await updateBadge();
  await notifyStateChanged();
  return {
    action: 'login',
    username: credential.username,
    password: credential.password,
    rememberMe: true
  };
}

async function handleLoginResult(sender, message) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.tab ||
    !sender.url || !CasClassify.isIdsLoginUrl(sender.url)) {
    return { ok: false, reason: 'invalidSender' };
  }
  if (!activeAttempt || activeAttempt.tabId !== sender.tab.id ||
    (activeAttempt.documentId && activeAttempt.documentId !== sender.documentId)) {
    return { ok: false, reason: 'staleResult' };
  }
  activeAttempt = null;
  const outcome = typeof message.outcome === 'string' ? message.outcome : 'loginFailed';
  const detail = typeof message.detail === 'string' ? message.detail : '';
  await mutateState((state) => CasPolicy.applyLoginOutcome(state, outcome, detail, Date.now()));
  await updateBadge();
  await notifyStateChanged();
  return { ok: true };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  (async () => {
    if (!message || typeof message.type !== 'string') {
      return { ok: false, error: '无效消息' };
    }
    const fromPopup = isExtensionPageSender(sender);
    switch (message.type) {
      case 'LOGIN_PAGE_READY':
        return handleLoginPageReady(sender);
      case 'AUTO_LOGIN_RESULT':
        return handleLoginResult(sender, message);
      case 'MANUAL_LOGOUT': {
        if (!sender || sender.id !== chrome.runtime.id) {
          return { ok: false };
        }
        await markManualLogout();
        return { ok: true };
      }
      case 'IDS_AUTHENTICATED_HINT': {
        if (!sender || sender.id !== chrome.runtime.id || !sender.url ||
          new URL(sender.url).hostname !== 'ids.chd.edu.cn') {
          return { ok: false };
        }
        void probeStatus();
        return { ok: true };
      }
      case 'GET_STATE': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        return { ok: true, state: await buildPublicState() };
      }
      case 'CHECK_STATUS': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        await probeStatus();
        return { ok: true, state: await buildPublicState() };
      }
      case 'SAVE_CREDENTIALS': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        const username = typeof message.username === 'string' ? message.username.trim() : '';
        const password = typeof message.password === 'string' ? message.password : '';
        if (!username || username.length > 100) {
          return { ok: false, error: '请输入有效的学号/工号' };
        }
        if (!password || password.length > 32) {
          return { ok: false, error: '请输入密码（学校页面限制最多 32 位）' };
        }
        try {
          await saveCredential(username, password);
          await mutateState((state) => CasPolicy.applyCredentialsSaved(state));
        } catch (e) {
          return { ok: false, error: '保存凭据失败，请重试' };
        }
        await updateBadge();
        await notifyStateChanged();
        return { ok: true, state: await buildPublicState() };
      }
      case 'CLEAR_CREDENTIALS': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        activeAttempt = null;
        await clearCredential();
        await mutateState((state) => CasPolicy.applyCredentialsCleared(state));
        await updateBadge();
        await notifyStateChanged();
        return { ok: true, state: await buildPublicState() };
      }
      case 'SET_ENABLED': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        const enabled = message.enabled === true;
        await mutateState((state) => CasPolicy.applySetEnabled(state, enabled));
        await updateBadge();
        await notifyStateChanged();
        return { ok: true, state: await buildPublicState() };
      }
      case 'RETRY': {
        if (!fromPopup) {
          return { ok: false, error: 'forbidden' };
        }
        await mutateState((state) => CasPolicy.applyRetry(state));
        await updateBadge();
        await notifyStateChanged();
        return { ok: true, state: await buildPublicState() };
      }
      default:
        return { ok: false, error: '未知消息' };
    }
  })().then(sendResponse).catch((e) => {
    sendResponse({ ok: false, error: '后台处理失败' });
  });
  return true;
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    if (details.type === 'main_frame' && details.tabId >= 0 &&
      CasClassify.isLogoutUrl(details.url)) {
      void markManualLogout();
    }
  },
  { urls: ['*://*.chd.edu.cn/*'], types: ['main_frame'] }
);

chrome.webRequest.onBeforeRedirect.addListener(
  (details) => {
    if (details.type === 'main_frame' && details.tabId >= 0 &&
      details.statusCode >= 300 && details.statusCode < 400 &&
      CasClassify.isIdsLoginUrl(details.url)) {
      void handleManualLoginRedirect();
    }
  },
  { urls: ['https://ids.chd.edu.cn/authserver/login*'], types: ['main_frame'] }
);

chrome.runtime.onInstalled.addListener(() => {
  void (async () => {
    await loadState();
    await updateBadge();
  })();
});