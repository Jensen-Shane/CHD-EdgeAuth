'use strict';

const $ = (id) => document.getElementById(id);

let state = null;
let editing = false;
let clearConfirmUntil = 0;
let clearConfirmTimer = null;
let flash = null;
let flashTimer = null;

function sendMessage(message) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(message, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message || '通信失败' });
          return;
        }
        resolve(response || { ok: false, error: '无响应' });
      });
    } catch (e) {
      resolve({ ok: false, error: '扩展后台不可用' });
    }
  });
}

function setFlash(text, kind) {
  flash = text ? { text, kind: kind || 'info' } : null;
  if (flashTimer) {
    clearTimeout(flashTimer);
    flashTimer = null;
  }
  if (flash) {
    flashTimer = setTimeout(() => {
      flash = null;
      flashTimer = null;
      render();
    }, 3500);
  }
}

function formatTime(ts) {
  if (!ts) {
    return '';
  }
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay = d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
    const time = d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (sameDay) {
      return `今天 ${time}`;
    }
    const date = d.toLocaleDateString('zh-CN', { month: '2-digit', day: '2-digit' });
    return `${date} ${time}`;
  } catch (e) {
    return '';
  }
}

function pauseMessage(state) {
  switch (state.pausedReason) {
    case 'logout':
      return {
        kind: 'warn',
        text: '检测到主动退出登录，自动登录已暂停。重新开启开关，或在学校页面手动登录一次即可恢复。',
        retry: false
      };
    case 'captcha':
      return {
        kind: 'warn',
        text: '需要输入验证码，自动登录已暂停。请在学校登录页完成验证码并手动登录，或稍后点击重试。',
        retry: true
      };
    case 'invalidCredential':
      return {
        kind: 'error',
        text: '学号或密码可能错误，自动登录已暂停。请点击“修改”更新凭据后再试。',
        retry: false
      };
    case 'networkError':
      return {
        kind: 'error',
        text: '网络异常，自动登录已暂停。请检查网络后点击重试。',
        retry: true
      };
    case 'vaultError':
      return {
        kind: 'error',
        text: '本地凭据无法解密，请清除后重新保存学号密码。',
        retry: false
      };
    default:
      return {
        kind: 'error',
        text: state.lastError || '自动登录失败，已暂停。请检查后重试。',
        retry: true
      };
  }
}

function computePill(state) {
  if (!state) {
    return { text: '加载中', cls: 'pill-unknown' };
  }
  if (state.loggingIn || state.status === 'loggingIn') {
    return { text: '自动登录中', cls: 'pill-neutral' };
  }
  if (state.pausedReason) {
    return { text: '已暂停', cls: 'pill-warn' };
  }
  if (state.status === 'authenticated') {
    return { text: '已登录', cls: 'pill-ok' };
  }
  if (state.status === 'unauthenticated') {
    if (!state.enabled) {
      return { text: '已关闭', cls: 'pill-unknown' };
    }
    return { text: state.hasCredentials ? '未登录' : '未配置', cls: 'pill-unknown' };
  }
  return { text: '无法确认', cls: 'pill-unknown' };
}

function render() {
  if (!state) {
    return;
  }

  const pill = computePill(state);
  const pillEl = $('statusPill');
  pillEl.textContent = pill.text;
  pillEl.className = `pill ${pill.cls}`;

  $('enabledToggle').checked = !!state.enabled;

  const messageBox = $('messageBox');
  const messageText = $('messageText');
  const retryBtn = $('retryBtn');
  messageBox.className = 'message hidden';
  retryBtn.classList.add('hidden');

  if (state.pausedReason) {
    const pm = pauseMessage(state);
    messageBox.className = `message message-${pm.kind}`;
    messageText.textContent = pm.text;
    if (pm.retry) {
      retryBtn.textContent = '重试';
      retryBtn.classList.remove('hidden');
    }
  } else if (!state.enabled) {
    const hint = $('toggleHint');
    hint.textContent = '自动登录已关闭';
  } else if (state.status === 'unknown') {
    messageBox.className = 'message message-info';
    messageText.textContent = '当前无法确认登录状态，请检查是否已连接校园网。';
    retryBtn.textContent = '重新检查';
    retryBtn.classList.remove('hidden');
  }

  const hintEl = $('toggleHint');
  if (state.pausedReason === 'logout') {
    hintEl.textContent = '主动退出后已暂停，重新开启即可恢复';
  } else if (!state.enabled) {
    hintEl.textContent = '自动登录已关闭';
  } else if (!state.hasCredentials) {
    hintEl.textContent = '保存学号密码后，访问学校系统时将自动登录';
  } else {
    hintEl.textContent = '检测到统一认证登录页时自动填写并登录';
  }

  const hasCred = !!state.hasCredentials;
  const showForm = !hasCred || editing;
  $('savedBox').classList.toggle('hidden', showForm);
  $('credForm').classList.toggle('hidden', !showForm);
  $('credState').textContent = hasCred ? (editing ? '修改中' : '已保存') : '未保存';

  if (hasCred && !editing) {
    $('savedUsername').textContent = state.username || '已保存';
  }

  const saveBtn = $('saveBtn');
  saveBtn.textContent = hasCred ? '更新凭据' : '保存并启用';
  $('cancelEditBtn').classList.toggle('hidden', !(hasCred && editing));

  if (flash) {
    messageBox.className = `message message-${flash.kind}`;
    messageText.textContent = flash.text;
    retryBtn.classList.add('hidden');
  } else if (!state.pausedReason && state.enabled && state.status !== 'unknown') {
    formErrorHide();
  }

  const lastAction = $('lastAction');
  if (state.lastOutcome === 'success' && state.lastLoginAt) {
    lastAction.textContent = `最近自动登录：${formatTime(state.lastLoginAt)}`;
  } else if (state.lastOutcome === 'manual' && state.lastLoginAt) {
    lastAction.textContent = `最近登录：${formatTime(state.lastLoginAt)}`;
  } else if (state.lastOutcome === 'logout') {
    lastAction.textContent = '已检测到退出登录，自动登录已暂停';
  } else {
    lastAction.textContent = '';
  }
}

function formErrorShow(text) {
  const el = $('formError');
  el.textContent = text;
  el.classList.remove('hidden');
}

function formErrorHide() {
  const el = $('formError');
  el.textContent = '';
  el.classList.add('hidden');
}

async function refreshState() {
  const res = await sendMessage({ type: 'GET_STATE' });
  if (res && res.ok && res.state) {
    state = res.state;
    render();
  }
}

async function checkStatus() {
  const res = await sendMessage({ type: 'CHECK_STATUS' });
  if (res && res.ok && res.state) {
    state = res.state;
    render();
  }
}

async function onToggleChange() {
  const enabled = $('enabledToggle').checked;
  const res = await sendMessage({ type: 'SET_ENABLED', enabled });
  if (res && res.ok && res.state) {
    state = res.state;
    render();
  }
}

async function onCredSubmit(event) {
  event.preventDefault();
  formErrorHide();
  const username = $('usernameInput').value.trim();
  const password = $('passwordInput').value;
  if (!username) {
    formErrorShow('请输入学号或工号');
    $('usernameInput').focus();
    return;
  }
  if (!password) {
    formErrorShow('请输入统一身份认证密码');
    $('passwordInput').focus();
    return;
  }
  if (password.length > 32) {
    formErrorShow('学校页面限制密码最多 32 位');
    return;
  }
  const saveBtn = $('saveBtn');
  saveBtn.disabled = true;
  const res = await sendMessage({ type: 'SAVE_CREDENTIALS', username, password });
  saveBtn.disabled = false;
  if (!res || !res.ok) {
    formErrorShow((res && res.error) || '保存失败，请重试');
    return;
  }
  state = res.state;
  editing = false;
  $('passwordInput').value = '';
  formErrorHide();
  setFlash('凭据已加密保存，访问学校系统时将自动登录', 'info');
  render();
}

function resetClearConfirm() {
  clearConfirmUntil = 0;
  if (clearConfirmTimer) {
    clearTimeout(clearConfirmTimer);
    clearConfirmTimer = null;
  }
  const btn = $('clearCredBtn');
  btn.textContent = '清除';
  btn.classList.remove('btn-danger-solid');
}

async function onClearClick() {
  const btn = $('clearCredBtn');
  const now = Date.now();
  if (now < clearConfirmUntil) {
    resetClearConfirm();
    const res = await sendMessage({ type: 'CLEAR_CREDENTIALS' });
    if (res && res.ok && res.state) {
      state = res.state;
      editing = false;
      $('passwordInput').value = '';
      $('usernameInput').value = '';
      formErrorHide();
      setFlash('已清除本机保存的登录凭据', 'info');
      render();
    }
    return;
  }
  clearConfirmUntil = now + 3000;
  btn.textContent = '再点一次清除';
  btn.classList.add('btn-danger-solid');
  clearConfirmTimer = setTimeout(() => {
    resetClearConfirm();
  }, 3000);
}

function onEditClick() {
  editing = true;
  formErrorHide();
  $('usernameInput').value = state && state.username ? state.username : '';
  $('passwordInput').value = '';
  render();
  $('passwordInput').focus();
}

function onCancelEdit() {
  editing = false;
  formErrorHide();
  $('passwordInput').value = '';
  render();
}

async function onRetryClick() {
  if (state && !state.pausedReason && state.status === 'unknown') {
    await checkStatus();
    return;
  }
  const res = await sendMessage({ type: 'RETRY' });
  if (res && res.ok && res.state) {
    state = res.state;
    render();
  }
  try {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs && tabs[0];
    if (tab && typeof tab.id === 'number' && typeof tab.url === 'string' &&
      /^https:\/\/ids\.chd\.edu\.cn\/authserver\/login/.test(tab.url)) {
      chrome.tabs.reload(tab.id);
      window.close();
      return;
    }
  } catch (e) {
    // 当前标签页无法访问时，只清除暂停状态。
  }
  setFlash('已恢复自动登录，请重新打开学校页面', 'info');
  render();
}

function attachEvents() {
  $('enabledToggle').addEventListener('change', onToggleChange);
  $('credForm').addEventListener('submit', onCredSubmit);
  $('editCredBtn').addEventListener('click', onEditClick);
  $('cancelEditBtn').addEventListener('click', onCancelEdit);
  $('clearCredBtn').addEventListener('click', onClearClick);
  $('retryBtn').addEventListener('click', onRetryClick);

  chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'STATE_CHANGED' && message.state) {
      state = message.state;
      render();
    }
  });
}

async function init() {
  attachEvents();
  await refreshState();
  render();
  await checkStatus();
  render();
}

document.addEventListener('DOMContentLoaded', () => {
  void init();
});