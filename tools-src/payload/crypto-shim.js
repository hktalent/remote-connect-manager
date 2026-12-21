// payload-playground 的 Node 内置模块垫片：它只 import 了 crypto 的
// createHash / createHmac / randomBytes / randomInt。浏览器端这些能力要么用
// WebCrypto 异步实现（与本工具的同步 API 不兼容），要么直接报错，避免静默给出
// 错误结果。JWT 签名/HMAC/Hash 请走「🔑 JWT」与「🧬 Decoder」里的 WebCrypto 实现。
const boom = (name) => () => {
  throw new Error(`${name} 在浏览器环境不可用：请使用 JWT 解码器或 Decoder++ 流水线中的 WebCrypto 实现`);
};

export const createHash = boom('crypto.createHash');
export const createHmac = boom('crypto.createHmac');
export const randomBytes = boom('crypto.randomBytes');
export const randomInt = boom('crypto.randomInt');
export const webcrypto = globalThis.crypto;
export default { createHash, createHmac, randomBytes, randomInt, webcrypto };
