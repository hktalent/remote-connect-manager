// 把 payload-playground（npm, MIT）打成浏览器 IIFE：window.PP
// 用法：ESBUILD_PATH=/path/to/esbuild node build.mjs <pkgDir> <outFile>
import { createRequire } from 'node:module';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const [pkgDir, outFile] = process.argv.slice(2);
if (!pkgDir || !outFile) {
  console.error('用法: node build.mjs <payload-playground 包目录> <输出文件>');
  process.exit(2);
}
const require = createRequire(import.meta.url);
const esbuildPath = process.env.ESBUILD_PATH || path.join(here, 'node_modules/esbuild');
const esbuild = require(fs.existsSync(esbuildPath) ? esbuildPath : 'esbuild');

const entry = path.join(pkgDir, 'dist/generators.js');
if (!fs.existsSync(entry)) {
  console.error(`找不到 ${entry}`);
  process.exit(1);
}

await esbuild.build({
  entryPoints: [entry],
  bundle: true,
  format: 'iife',
  globalName: 'PP',
  platform: 'browser',
  target: ['es2020'],
  inject: [path.join(here, 'shim.js')],
  alias: { crypto: path.join(here, 'crypto-shim.js') },
  outfile: outFile,
  legalComments: 'none',
  banner: {
    js: '/* payload-playground (MIT) — bundled for remote-connect-manager. /tools/payload/ */',
  },
});
console.log(`bundled -> ${outFile} (${(fs.statSync(outFile).size / 1024).toFixed(0)}K)`);
