import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const rel of ['lib/cas-crypto.js', 'lib/cas-classify.js', 'lib/vault.js', 'lib/policy.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
}

const { CasAuthCrypto, CasClassify, CasVault, CasPolicy } = globalThis;

test('CAS 密码加密结果与 MyCHU 固定向量一致', async () => {
  const vector = {
    password: 'TestPass#2026',
    salt: 'REWFlQgUggbitNfs',
    prefix: 'ABCDEFGHJKABCDEFGHJKABCDEFGHJKABCDEFGHJKABCDEFGHJKABCDEFGHJKMNPQ',
    iv: 'ABCDEFGHJKLMNPQR',
    expectedBase64: 'ofEjHjZHWV3fXY29SRGSPPsvYcoedFYcV7sBa6TZvzsrVz64bdrFV4Y5nAXuTWz+3uuyD5E0uyIZRVHlam5sSJxtYQ1jsSleMuKpxpVmRp0='
  };
  const actual = await CasAuthCrypto.encryptWithFixedRandom(
    vector.password,
    vector.salt,
    vector.prefix,
    vector.iv
  );
  assert.equal(actual, vector.expectedBase64);
});

test('随机串长度与字符集符合学校 encrypt.js', () => {
  const chars = new Set(CasAuthCrypto.AES_CHARS.split(''));
  const prefix = CasAuthCrypto.randomString(64);
  const iv = CasAuthCrypto.randomString(16);
  assert.equal(prefix.length, 64);
  assert.equal(iv.length, 16);
  for (const ch of prefix + iv) {
    assert.ok(chars.has(ch));
  }
});

test('每次密码加密使用随机前缀与 IV，结果不固定', async () => {
  const a = await CasAuthCrypto.encryptPassword('Passw0rd!', 'abcdefgh12345678');
  const b = await CasAuthCrypto.encryptPassword('Passw0rd!', 'abcdefgh12345678');
  assert.match(a, /^[A-Za-z0-9+/]+=*$/);
  assert.match(b, /^[A-Za-z0-9+/]+=*$/);
  assert.notEqual(a, b);
});

test('登录错误页分类', () => {
  assert.equal(
    CasClassify.classifyLoginHtml('https://ids.chd.edu.cn/authserver/login', '<div>用户名或密码错误</div>').outcome,
    'invalidCredential'
  );
  assert.equal(
    CasClassify.classifyLoginHtml('https://ids.chd.edu.cn/authserver/login', '<div>请输入正确验证码</div>').outcome,
    'captcha'
  );
  assert.equal(
    CasClassify.classifyLoginHtml('https://ids.chd.edu.cn/authserver/login', '<form id="pwdFromId"></form>').outcome,
    'loginFailed'
  );
  assert.equal(
    CasClassify.classifyLoginHtml('https://portal.chd.edu.cn/', '<html>portal</html>').outcome,
    'success'
  );
});

test('会话探针分类', () => {
  const ok = CasClassify.classifyProbeResponse(
    200,
    JSON.stringify({ code: '0', message: 'SUCCESS', datas: { uid: '2026123456' } })
  );
  assert.deepEqual(ok, { status: 'authenticated', uid: '2026123456' });

  const expired = CasClassify.classifyProbeResponse(
    200,
    JSON.stringify({ code: '401', message: '未登录' })
  );
  assert.equal(expired.status, 'unauthenticated');

  const htmlLogin = CasClassify.classifyProbeResponse(200, '<html>统一身份认证</html>');
  assert.equal(htmlLogin.status, 'unauthenticated');

  assert.equal(CasClassify.classifyProbeResponse(500, '').status, 'unknown');
  assert.equal(CasClassify.classifyProbeResponse(200, 'not json').status, 'unknown');
});

test('登录页与退出 URL 识别', () => {
  assert.equal(CasClassify.isIdsLoginUrl('https://ids.chd.edu.cn/authserver/login?service=https%3A%2F%2Fportal.chd.edu.cn'), true);
  assert.equal(CasClassify.isIdsLoginUrl('https://portal.chd.edu.cn/authserver/login'), false);
  assert.equal(CasClassify.isLogoutUrl('https://ids.chd.edu.cn/authserver/logout?service=x'), true);
  assert.equal(CasClassify.isLogoutUrl('https://portal.chd.edu.cn/cas/logout'), true);
  assert.equal(CasClassify.isLogoutUrl('https://portal.chd.edu.cn/login'), false);
  assert.equal(CasClassify.isLogoutUrl('https://example.com/logout'), false);
});

test('登录成功后返回原 service 或个人中心', () => {
  const withService = 'https://ids.chd.edu.cn/authserver/login?service=https%3A%2F%2Fportal.chd.edu.cn%2F';
  assert.equal(CasClassify.resolvePostLoginTarget(withService), withService);
  assert.equal(
    CasClassify.resolvePostLoginTarget('https://ids.chd.edu.cn/authserver/login'),
    'https://ids.chd.edu.cn/authserver/index.do'
  );
});

test('凭据保险库 AES-GCM 加解密与篡改检测', async () => {
  const key = await CasVault.generateVaultKey();
  assert.equal(key.extractable, false);
  const payload = await CasVault.encryptJson(key, { username: '2026123456', password: 's3cret!' });
  assert.equal(payload.v, 1);
  assert.equal(payload.alg, 'AES-GCM');
  assert.ok(!JSON.stringify(payload).includes('s3cret'));
  assert.deepEqual(await CasVault.decryptJson(key, payload), {
    username: '2026123456',
    password: 's3cret!'
  });

  const otherKey = await CasVault.generateVaultKey();
  await assert.rejects(() => CasVault.decryptJson(otherKey, payload));

  const tampered = { ...payload, data: payload.data.slice(0, -4) + 'AAAA' };
  await assert.rejects(() => CasVault.decryptJson(key, tampered));
});

test('自动登录准入条件', () => {
  const base = CasPolicy.normalizeState({});
  assert.deepEqual(CasPolicy.canAutoLogin(base, true), { ok: true, reason: '' });
  assert.deepEqual(CasPolicy.canAutoLogin({ ...base, enabled: false }, true), { ok: false, reason: 'disabled' });
  assert.deepEqual(CasPolicy.canAutoLogin({ ...base, pausedReason: 'captcha' }, true), { ok: false, reason: 'captcha' });
  assert.deepEqual(CasPolicy.canAutoLogin(base, false), { ok: false, reason: 'noCredentials' });
});

test('登录结果状态转移', () => {
  const base = CasPolicy.normalizeState({ pausedReason: 'logout', enabled: false });
  const captcha = CasPolicy.applyLoginOutcome(base, 'captcha', '需要验证码', 1000);
  assert.equal(captcha.pausedReason, 'captcha');
  assert.equal(captcha.enabled, false);
  assert.equal(captcha.lastError, '需要验证码');
  assert.equal(captcha.lastOutcome, 'failed');

  const wrong = CasPolicy.applyLoginOutcome(base, 'invalidCredential', '密码错误', 2000);
  assert.equal(wrong.pausedReason, 'invalidCredential');

  const success = CasPolicy.applyLoginOutcome(wrong, 'success', '', 3000);
  assert.equal(success.pausedReason, null);
  assert.equal(success.lastError, '');
  assert.equal(success.lastOutcome, 'success');
  assert.equal(success.lastStatus, 'authenticated');
  assert.equal(success.lastLoginAt, 3000);
});

test('主动退出会暂停并关闭开关，手动登录后恢复', () => {
  const active = CasPolicy.normalizeState({});
  const loggedOut = CasPolicy.applyManualLogout(active, 1000);
  assert.equal(loggedOut.enabled, false);
  assert.equal(loggedOut.pausedReason, 'logout');
  assert.equal(loggedOut.lastOutcome, 'logout');

  const resumed = CasPolicy.applyAuthenticatedProbe(loggedOut, 2000);
  assert.equal(resumed.enabled, true);
  assert.equal(resumed.pausedReason, null);
  assert.equal(resumed.lastError, '');
  assert.equal(resumed.lastOutcome, 'manual');
  assert.equal(resumed.lastLoginAt, 2000);

  const disabledByUser = CasPolicy.applySetEnabled(active, false);
  const probeWhileDisabled = CasPolicy.applyAuthenticatedProbe(disabledByUser, 3000);
  assert.equal(probeWhileDisabled.enabled, false);
  assert.equal(probeWhileDisabled.pausedReason, null);
});

test('失败暂停、重试、开关与凭据保存的恢复逻辑', () => {
  const failed = CasPolicy.applyLoginOutcome(CasPolicy.normalizeState({}), 'networkError', '网络异常', 100);
  assert.equal(failed.pausedReason, 'networkError');
  assert.equal(failed.enabled, true);

  const retried = CasPolicy.applyRetry(failed);
  assert.equal(retried.pausedReason, null);
  assert.equal(retried.enabled, true);
  assert.equal(retried.lastError, '');

  const toggledOff = CasPolicy.applySetEnabled(failed, false);
  assert.equal(toggledOff.enabled, false);
  assert.equal(toggledOff.pausedReason, null);
  const toggledOn = CasPolicy.applySetEnabled(CasPolicy.applyManualLogout(failed, 200), true);
  assert.equal(toggledOn.enabled, true);
  assert.equal(toggledOn.pausedReason, null);

  const savedAfterLogout = CasPolicy.applyCredentialsSaved(CasPolicy.applyManualLogout(failed, 300));
  assert.equal(savedAfterLogout.enabled, true);
  assert.equal(savedAfterLogout.pausedReason, null);

  const savedWhileDisabled = CasPolicy.applyCredentialsSaved(CasPolicy.applySetEnabled(failed, false));
  assert.equal(savedWhileDisabled.enabled, false);

  const cleared = CasPolicy.applyCredentialsCleared({ ...failed, vault: { v: 1 } });
  assert.equal(cleared.vault, null);
  assert.equal(cleared.pausedReason, null);
});

test('清空凭据后不可自动登录', () => {
  const cleared = CasPolicy.applyCredentialsCleared(CasPolicy.normalizeState({ vault: { v: 1 } }));
  assert.deepEqual(CasPolicy.canAutoLogin(cleared, !!cleared.vault), {
    ok: false,
    reason: 'noCredentials'
  });
});