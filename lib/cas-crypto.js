(function (root) {
  'use strict';

  // 与学校统一认证登录页 encrypt.js 保持一致的字符集。
  const AES_CHARS = 'ABCDEFGHJKMNPQRSTWXYZabcdefhijkmnprstwxyz2345678';

  function randomString(length) {
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    let out = '';
    for (let i = 0; i < length; i++) {
      out += AES_CHARS.charAt(bytes[i] % AES_CHARS.length);
    }
    return out;
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    if (typeof btoa === 'function') {
      return btoa(binary);
    }
    return Buffer.from(bytes).toString('base64');
  }

  function base64ToBytes(text) {
    if (typeof atob === 'function') {
      const binary = atob(text);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      return bytes;
    }
    return new Uint8Array(Buffer.from(text, 'base64'));
  }

  async function encryptWithFixedRandom(password, salt, prefix, ivText) {
    const encoder = new TextEncoder();
    const plainBytes = encoder.encode(prefix + password);
    const keyBytes = encoder.encode(salt);
    const ivBytes = encoder.encode(ivText);
    const key = await crypto.subtle.importKey(
      'raw',
      keyBytes,
      { name: 'AES-CBC' },
      false,
      ['encrypt']
    );
    const encrypted = await crypto.subtle.encrypt(
      { name: 'AES-CBC', iv: ivBytes },
      key,
      plainBytes
    );
    return bytesToBase64(new Uint8Array(encrypted));
  }

  async function encryptPassword(password, salt) {
    const prefix = randomString(64);
    const ivText = randomString(16);
    return encryptWithFixedRandom(password, salt, prefix, ivText);
  }

  root.CasAuthCrypto = {
    AES_CHARS,
    randomString,
    bytesToBase64,
    base64ToBytes,
    encryptWithFixedRandom,
    encryptPassword
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);