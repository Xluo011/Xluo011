// 生成可直接上传到 GitHub 的干净目录 github-deploy/（只含源码，不含缓存/构建产物）。
// 用法：node tools/make-repo.mjs
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../lib/cache.mjs';

const OUT = path.join(PROJECT_ROOT, 'github-deploy');

const FILES = [
  'package.json',
  'README.md',
  'DEPLOY.md',
  '.gitignore',
  'server.mjs',
  'sync.mjs',
  'tunnel.mjs',
  'build-static.mjs',
  'data/uppers.json',
];

const DIRS = ['lib', 'public', 'tools', 'test', '.github'];

async function copyDir(from, to) {
  await fs.mkdir(to, { recursive: true });
  for (const entry of await fs.readdir(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) await copyDir(src, dst);
    else await fs.copyFile(src, dst);
  }
}

await fs.rm(OUT, { recursive: true, force: true });
await fs.mkdir(OUT, { recursive: true });

for (const f of FILES) {
  const src = path.join(PROJECT_ROOT, f);
  const dst = path.join(OUT, f);
  await fs.mkdir(path.dirname(dst), { recursive: true });
  try {
    await fs.copyFile(src, dst);
  } catch {
    console.warn(`跳过（不存在）：${f}`);
  }
}

for (const d of DIRS) {
  const src = path.join(PROJECT_ROOT, d);
  try {
    await copyDir(src, path.join(OUT, d));
  } catch {
    console.warn(`跳过（不存在）：${d}`);
  }
}

// 缓存/总结/构建产物不进仓库
for (const ignored of ['data/cache', 'data/mine', 'data/logs', 'dist']) {
  await fs.rm(path.join(OUT, ignored), { recursive: true, force: true });
}

const list = async (dir, depth = 0) => {
  let out = '';
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    out += `${'  '.repeat(depth)}${entry.name}${entry.isDirectory() ? '/' : ''}\n`;
    if (entry.isDirectory() && depth < 2) out += await list(path.join(dir, entry.name), depth + 1);
  }
  return out;
};

console.log(`已生成 ${OUT}\n`);
console.log(await list(OUT));
console.log('下一步：把 github-deploy 里的内容上传到 GitHub 新仓库（见 DEPLOY.md）');
