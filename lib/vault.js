(function (root) {
  'use strict';

  function toBase64(bytes) {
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

  function fromBase64(text) {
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

  async function generateVaultKey() {
    return crypto.subtle.generateKey(
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt', 'decrypt']
    );
  }

  async function encryptJson(key, value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(value));
    const cipher = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      plain
    );
    return {
      v: 1,
      alg: 'AES-GCM',
      iv: toBase64(iv),
      data: toBase64(new Uint8Array(cipher))
    };
  }

  async function decryptJson(key, payload) {
    if (!payload || payload.v !== 1 || payload.alg !== 'AES-GCM' ||
      typeof payload.iv !== 'string' || typeof payload.data !== 'string') {
      throw new Error('invalid vault payload');
    }
    const iv = fromBase64(payload.iv);
    const data = fromBase64(payload.data);
    const plain = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: iv },
      key,
      data
    );
    return JSON.parse(new TextDecoder().decode(plain));
  }

  root.CasVault = {
    generateVaultKey,
    encryptJson,
    decryptJson
  };
})(typeof globalThis !== 'undefined' ? globalThis : self);