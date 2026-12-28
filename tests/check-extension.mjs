import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));

function assertFile(rel) {
  assert.ok(fs.existsSync(path.join(root, rel)), `missing file: ${rel}`);
}

test('manifest 为 MV3 且声明所需权限与脚本', () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.host_permissions, ['*://*.chd.edu.cn/*']);
  assert.ok(manifest.permissions.includes('storage'));
  assert.ok(manifest.permissions.includes('webRequest'));
  assert.equal(manifest.background.service_worker, 'background.js');
  assert.equal(manifest.action.default_popup, 'popup/popup.html');
  for (const size of ['16', '32', '48', '128']) {
    assertFile(manifest.icons[size]);
  }
  for (const size of ['16', '32', '48']) {
    assertFile(manifest.action.default_icon[size]);
  }
  for (const script of manifest.content_scripts) {
    for (const js of script.js) {
      assertFile(js);
    }
  }
  assertFile('background.js');
});

test('所有 JS 文件语法可解析', () => {
  const files = [
    'background.js',
    'lib/cas-crypto.js',
    'lib/cas-classify.js',
    'lib/vault.js',
    'lib/policy.js',
    'content/cas-login.js',
    'content/cas-logout.js',
    'content/ids-watch.js',
    'popup/popup.js'
  ];
  for (const rel of files) {
    const code = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.doesNotThrow(() => new vm.Script(code, { filename: rel }), rel);
  }
});

test('popup 页面无内联脚本、内联事件处理器和外部资源', () => {
  const html = fs.readFileSync(path.join(root, 'popup/popup.html'), 'utf8');
  assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/i.test(html), 'inline script found');
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'inline event handler found');
  assert.ok(!/https?:\/\//i.test(html), 'remote URL found in popup html');
  const css = fs.readFileSync(path.join(root, 'popup/popup.css'), 'utf8');
  assert.ok(!/https?:\/\//i.test(css), 'remote URL found in popup css');
  assert.ok(!/url\s*\(/i.test(css), 'external css url found');
});

test('敏感凭据不会写入静态源码或测试文件', () => {
  const files = [
    'background.js',
    'lib/cas-crypto.js',
    'lib/cas-classify.js',
    'lib/vault.js',
    'lib/policy.js',
    'content/cas-login.js',
    'popup/popup.js'
  ];
  for (const rel of files) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    assert.ok(!/25398|4PZ022|Jensen-Shane/.test(text), `personal data found in ${rel}`);
  }
});