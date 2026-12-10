// 覆盖率统计：每位 UP 主有多少视频抓到了字幕、多少已经有我的总结。
// 用法：node tools/coverage.mjs
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, diskGet, keyFor } from '../lib/cache.mjs';
import { ensureIndex, search } from '../lib/search.mjs';

await ensureIndex({ maxAgeMs: 1 });
const { groups } = await search({ type: 'video', limit: 2000 });
const mineDir = path.join(DATA_DIR, 'mine', 'videos');
const mineFiles = new Set(
  (await fs.readdir(mineDir).catch(() => [])).map((f) => f.replace(/\.json$/, ''))
);

let readable = 0;
const rows = [];
for (const v of groups.videos) {
  const hit = await diskGet(keyFor(`/api/uppers/${v.uid}/videos/${encodeURIComponent(v.bvid)}/reading`));
  const hasText = Boolean(hit?.data?.transcript);
  if (hasText) readable += 1;
  rows.push({ ...v, hasText, hasMine: mineFiles.has(`${v.uid}_${v.bvid}`) });
}

console.log(`缓存视频 ${rows.length} 条 · 有字幕 ${readable} 条 · 已有我的总结 ${mineFiles.size} 条\n`);

const roster = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'uppers.json'), 'utf8'));
for (const u of roster) {
  const own = rows.filter((v) => v.uid === u.uid);
  const text = own.filter((v) => v.hasText).length;
  const mine = own.filter((v) => v.hasMine).length;
  console.log(`  ${u.name.padEnd(12, ' ')} 缓存 ${String(own.length).padStart(3)} · 有字幕 ${String(text).padStart(3)} · 已有总结 ${mine}`);
}
