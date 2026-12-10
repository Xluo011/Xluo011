// 定时任务里补一期日报（只补最近一个「有素材但还没有我的版本」的日期）。
// 用法：node tools/fill-report.mjs [--force]
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../lib/cache.mjs';
import { ensureIndex, search } from '../lib/search.mjs';
import { summarizeReport } from '../lib/summarize.mjs';
import { llmReady, llmConfig } from '../lib/config.mjs';

if (!llmReady) {
  console.log('[report] 没有可用的模型 key，跳过');
  process.exit(0);
}

await ensureIndex({ maxAgeMs: 1 });
const { groups } = await search({ type: 'video', limit: 500 });
const latest = groups.videos[0];
if (!latest) {
  console.log('[report] 缓存里还没有视频');
  process.exit(0);
}

// 北京时间自然日
const date = new Date((latest.pub_ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
const file = path.join(DATA_DIR, 'mine', 'reports', `${date}.json`);
const force = process.argv.includes('--force');

if (!force && (await fs.access(file).then(() => true).catch(() => false))) {
  console.log(`[report] ${date} 已有我的版本，跳过`);
  process.exit(0);
}

console.log(`[report] 生成 ${date}（${llmConfig.model}）`);
try {
  const r = await summarizeReport({ date, force });
  console.log(`[report] 完成：${(r.data.summary || '').length} 字 · 素材 ${r.data.material_count} 条`);
} catch (err) {
  console.log(`[report] 跳过：${err?.message || err}`);
}
