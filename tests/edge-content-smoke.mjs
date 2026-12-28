import assert from 'node:assert/strict';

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
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw new Error('eval exception: ' + JSON.stringify(res.exceptionDetails));
    return res.result && res.result.value;
  }
  close() { this.ws.close(); }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let extId = process.argv[3] || '';
const list = await (await fetch(`${BASE}/json/list`)).json();
for (const t of extId ? [] : list) {
  const m = /^chrome-extension:\/\/([^/]+)\/popup\/popup\.html/.exec(t.url || '');
  if (m) { extId = m[1]; break; }
}
if (!extId) {
  for (const t of list.filter((x) => x.type === 'service_worker' && x.url.endsWith('/background.js'))) {
    const c = new Cdp(t.webSocketDebuggerUrl);
    try {
      await c.connect();
      const name = await c.eval('chrome.runtime.getManifest().name');
      if (name === EXT_NAME) { extId = new URL(t.url).host; c.close(); break; }
      c.close();
    } catch (e) { c.close(); }
  }
}
assert.ok(extId, 'extension id not found');
console.log('extension id:', extId);

// 1) 未配置凭据时打开真实统一认证登录页：内容脚本不应发起自动提交。
const loginUrl = 'https://ids.chd.edu.cn/authserver/login?service=https%3A%2F%2Fportal.chd.edu.cn%2F';
const tab = await (await fetch(`${BASE}/json/new?${encodeURIComponent(loginUrl)}`, { method: 'PUT' })).json();
const page = new Cdp(tab.webSocketDebuggerUrl);
await page.connect();
await page.send('Network.enable');
await page.send('Page.enable');
await page.send('Runtime.enable');
await page.send('Page.reload');
await sleep(5000);
const requests = page.events
  .filter((e) => e.method === 'Network.requestWillBeSent')
  .map((e) => ({ method: e.params.request.method, url: e.params.request.url }));
const postRequests = requests.filter((r) => r.method === 'POST');
const loginPosts = postRequests.filter((r) => /\/authserver\/login/i.test(r.url));
const captchaPrecheck = requests.filter((r) => r.url.includes('checkNeedCaptcha'));
const html = await page.eval(`document.documentElement.innerHTML`);
console.log('login page loaded:', {
  url: await page.eval('location.href'),
  hasPwdFromId: html.includes('pwdFromId'),
  requestCount: requests.length,
  postCount: postRequests.length,
  postUrls: postRequests.map((r) => r.url),
  captchaPrecheckCount: captchaPrecheck.length
});
assert.equal(loginPosts.length, 0, 'must not POST login without credentials');
assert.equal(captchaPrecheck.length, 0, 'must not call captcha precheck without credentials');

// 2) 打开 CAS 退出地址：应检测为主动退出并关闭自动登录。
await page.send('Page.navigate', { url: 'https://ids.chd.edu.cn/authserver/logout' });
await sleep(3500);
await fetch(`${BASE}/json/close/${tab.id}`).catch(() => {});
page.close();

const popupTarget = await (await fetch(`${BASE}/json/new?chrome-extension://${extId}/popup/popup.html`, { method: 'PUT' })).json();
const popup = new Cdp(popupTarget.webSocketDebuggerUrl);
await popup.connect();
await popup.send('Runtime.enable');
await sleep(1200);
const logoutState = await popup.eval(`(async () => {
  const stored = await chrome.storage.local.get(['enabled', 'pausedReason', 'lastOutcome']);
  return stored;
})()`);
console.log('after logout url:', JSON.stringify(logoutState));
assert.equal(logoutState.pausedReason, 'logout');
assert.equal(logoutState.enabled, false);
assert.equal(logoutState.lastOutcome, 'logout');

// 3) 重新开启自动登录，恢复干净测试状态。
await popup.eval(`(async () => {
  const send = (msg) => new Promise(resolve => chrome.runtime.sendMessage(msg, r => resolve(r)));
  await send({ type: 'SET_ENABLED', enabled: true });
  return true;
})()`);
await sleep(500);
const restored = await popup.eval(`(async () => chrome.storage.local.get(['enabled', 'pausedReason']))()`);
console.log('restored state:', JSON.stringify(restored));
assert.equal(restored.enabled, true);
assert.equal(restored.pausedReason, null);

await fetch(`${BASE}/json/close/${popupTarget.id}`).catch(() => {});
popup.close();
process.exit(0);