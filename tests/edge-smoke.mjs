import fs from 'node:fs';

const PORT = process.argv[2] || '9333';
const BASE = `http://127.0.0.1:${PORT}`;
const EXT_NAME = 'CHD 统一身份认证保活';

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    const p = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (err) => { clearTimeout(timer); reject(err); }
      });
    });
    this.ws.send(JSON.stringify({ id, method, params }));
    return p;
  }
  async eval(expression, awaitPromise = true) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error('eval exception: ' + JSON.stringify(res.exceptionDetails));
    }
    return res.result && res.result.value;
  }
  close() {
    this.ws.close();
  }
}

async function listTargets() {
  const res = await fetch(`${BASE}/json/list`);
  return res.json();
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

const targets = await listTargets();
let extId = '';
for (const t of targets) {
  const m = /^chrome-extension:\/\/([^/]+)\/popup\/popup\.html/.exec(t.url || '');
  if (m) {
    extId = m[1];
    break;
  }
}
if (!extId) {
  for (const t of targets.filter((x) => x.type === 'service_worker' && x.url.endsWith('/background.js'))) {
    const cdp = new Cdp(t.webSocketDebuggerUrl);
    try {
      await cdp.connect();
      const name = await cdp.eval('chrome.runtime.getManifest().name');
      if (name === EXT_NAME) {
        extId = new URL(t.url).host;
        cdp.close();
        break;
      }
      cdp.close();
    } catch (e) {
      cdp.close();
    }
  }
}
if (!extId) {
  console.error('extension not found in targets');
  process.exit(1);
}
console.log('extension id:', extId);

const newTarget = await (await fetch(`${BASE}/json/new?chrome-extension://${extId}/popup/popup.html`, { method: 'PUT' })).json();
const popup = new Cdp(newTarget.webSocketDebuggerUrl);
await popup.connect();
await popup.send('Runtime.enable');
await popup.send('Log.enable');
await popup.send('Page.enable');
await sleep(800);
// 清理测试 profile 里可能残留的旧测试凭据，保证从干净状态开始。
await popup.eval(`(async () => {
  const send = (msg) => new Promise(resolve => chrome.runtime.sendMessage(msg, r => resolve(r)));
  await send({ type: 'CLEAR_CREDENTIALS' });
  await send({ type: 'SET_ENABLED', enabled: true });
  return true;
})()`);
await popup.send('Page.reload');
await sleep(2500);

const initial = await popup.eval(`({
  title: document.title,
  pill: document.getElementById('statusPill').textContent,
  pillClass: document.getElementById('statusPill').className,
  toggle: document.getElementById('enabledToggle').checked,
  formVisible: !document.getElementById('credForm').classList.contains('hidden'),
  savedVisible: !document.getElementById('savedBox').classList.contains('hidden'),
  msg: document.getElementById('messageText').textContent,
  msgBox: document.getElementById('messageBox').className,
  bodyWidth: document.body.scrollWidth,
  bodyHeight: document.body.scrollHeight
})`);
console.log('initial popup:', JSON.stringify(initial));

const shot1 = await popup.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('.edge-popup-initial.png', Buffer.from(shot1.data, 'base64'));

// 填入测试凭据并提交，验证加密保存、不落明文。
await popup.eval(`(() => {
  document.getElementById('usernameInput').value = 'testuser2026';
  document.getElementById('passwordInput').value = 'TestPass#2026';
  document.getElementById('credForm').requestSubmit();
  return true;
})()`);
await sleep(1200);
const saved = await popup.eval(`(async () => {
  const stored = await chrome.storage.local.get(null);
  const dbExists = await new Promise((resolve) => {
    const req = indexedDB.open('chd-auth-vault', 1);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction('keys', 'readonly');
      const get = tx.objectStore('keys').get('vault-key');
      get.onsuccess = () => resolve(get.result instanceof CryptoKey);
      get.onerror = () => resolve(false);
    };
    req.onerror = () => resolve(false);
  });
  return {
    pill: document.getElementById('statusPill').textContent,
    savedVisible: !document.getElementById('savedBox').classList.contains('hidden'),
    formVisible: !document.getElementById('credForm').classList.contains('hidden'),
    savedUsername: document.getElementById('savedUsername').textContent,
    vaultKeys: stored.vault ? Object.keys(stored.vault) : [],
    rawStorageContainsPlaintext: JSON.stringify(stored).includes('TestPass#2026') || JSON.stringify(stored).includes('testuser2026'),
    keyIsCryptoKey: dbExists,
    enabled: stored.enabled,
    pausedReason: stored.pausedReason || null
  };
})()`);
console.log('after save:', JSON.stringify(saved));

const shot2 = await popup.send('Page.captureScreenshot', { format: 'png' });
fs.writeFileSync('.edge-popup-saved.png', Buffer.from(shot2.data, 'base64'));

// 关闭自动登录开关再打开，验证状态更新。
const toggled = await popup.eval(`(async () => {
  const t = document.getElementById('enabledToggle');
  t.click();
  await new Promise(r => setTimeout(r, 600));
  const afterOff = { checked: t.checked, stored: (await chrome.storage.local.get('enabled')).enabled };
  t.click();
  await new Promise(r => setTimeout(r, 600));
  const afterOn = { checked: t.checked, stored: (await chrome.storage.local.get('enabled')).enabled };
  return { afterOff, afterOn };
})()`);
console.log('toggle test:', JSON.stringify(toggled));

// 两次点击清除凭据。
await popup.eval(`document.getElementById('clearCredBtn').click()`);
await sleep(200);
const confirmText = await popup.eval(`document.getElementById('clearCredBtn').textContent`);
await popup.eval(`document.getElementById('clearCredBtn').click()`);
await sleep(900);
const cleared = await popup.eval(`(async () => {
  const stored = await chrome.storage.local.get(null);
  return {
    hasVault: Boolean(stored.vault),
    formVisible: !document.getElementById('credForm').classList.contains('hidden'),
    savedVisible: !document.getElementById('savedBox').classList.contains('hidden'),
    credState: document.getElementById('credState').textContent
  };
})()`);
console.log('clear confirm text:', confirmText, 'after clear:', JSON.stringify(cleared));

const errors = popup.events.filter((e) =>
  e.method === 'Runtime.exceptionThrown' ||
  (e.method === 'Log.entryAdded' && ['error', 'warning'].includes(e.params.entry.level))
);
console.log('popup errors:', JSON.stringify(errors.map((e) => e.method === 'Log.entryAdded' ? e.params.entry.text : e.params.exceptionDetails.text)));
popup.close();
await fetch(`${BASE}/json/close/${newTarget.id}`).catch(() => {});
process.exit(0);