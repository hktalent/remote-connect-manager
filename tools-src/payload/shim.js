// 浏览器里没有 Node 的 Buffer：只实现 payload-playground 用到的那几个方法
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const utf8encode = (s) => new TextEncoder().encode(String(s));
function bytesToB64(bytes, urlSafe) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i], b1 = bytes[i + 1], b2 = bytes[i + 2];
    out += B64[b0 >> 2];
    out += B64[((b0 & 3) << 4) | ((b1 === undefined ? 0 : b1) >> 4)];
    out += b1 === undefined ? '=' : B64[((b1 & 15) << 2) | ((b2 === undefined ? 0 : b2) >> 6)];
    out += b2 === undefined ? '=' : B64[b2 & 63];
  }
  return urlSafe ? out.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') : out;
}
function b64ToBytes(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/=]/g, '');
  const out = [];
  for (let i = 0; i < s.length; i += 4) {
    const c2 = s[i + 2], c3 = s[i + 3];
    const n = (B64.indexOf(s[i]) << 18) | (B64.indexOf(s[i + 1]) << 12) |
      ((c2 === '=' || c2 === undefined ? 0 : B64.indexOf(c2)) << 6) |
      (c3 === '=' || c3 === undefined ? 0 : B64.indexOf(c3));
    out.push((n >> 16) & 255);
    if (c2 !== '=' && c2 !== undefined) out.push((n >> 8) & 255);
    if (c3 !== '=' && c3 !== undefined) out.push(n & 255);
  }
  return new Uint8Array(out);
}
function toStr(bytes, enc) {
  switch (enc) {
    case 'base64': return bytesToB64(bytes, false);
    case 'base64url': return bytesToB64(bytes, true);
    case 'hex': return Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('');
    case 'binary':
    case 'latin1': return Array.from(bytes).map((b) => String.fromCharCode(b)).join('');
    case 'utf16le': {
      let s = '';
      for (let i = 0; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes[i] | (bytes[i + 1] << 8));
      return s;
    }
    default: return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}
class Buf extends Uint8Array {
  toString(enc) { return toStr(this, enc); }
  toJSON() { return { type: 'Buffer', data: Array.from(this) }; }
}
export const Buffer = {
  from(value, enc) {
    if (typeof value === 'string') {
      if (enc === 'base64' || enc === 'base64url') return new Buf(b64ToBytes(value));
      if (enc === 'hex') return new Buf((value.match(/.{1,2}/g) || []).map((h) => parseInt(h, 16)));
      if (enc === 'utf16le') {
        const b = new Uint8Array(value.length * 2);
        for (let i = 0; i < value.length; i++) { b[i * 2] = value.charCodeAt(i) & 255; b[i * 2 + 1] = value.charCodeAt(i) >> 8; }
        return new Buf(b);
      }
      return new Buf(utf8encode(value));
    }
    if (value instanceof Uint8Array) return new Buf(value);
    if (Array.isArray(value)) return new Buf(value);
    return new Buf(0);
  },
  concat(list) {
    const arrs = list.map((b) => (b instanceof Uint8Array ? b : new Buf(b)));
    const len = arrs.reduce((n, b) => n + b.length, 0);
    const out = new Buf(len);
    let off = 0;
    for (const b of arrs) { out.set(b, off); off += b.length; }
    return out;
  },
  isBuffer(v) { return v instanceof Uint8Array; },
  byteLength(v) { return typeof v === 'string' ? utf8encode(v).length : v.length; },
};
