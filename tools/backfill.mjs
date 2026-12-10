// 批量补齐「我的总结」：只挑本地确实抓到字幕、且还没总结过的视频。
// 用法：node tools/backfill.mjs --limit 40
import { fillMine } from '../lib/summarize.mjs';
import { llmReady, llmConfig } from '../lib/config.mjs';

const args = process.argv.slice(2);
const i = args.indexOf('--limit');
const limit = i >= 0 ? Number(args[i + 1]) || llmConfig.batch : llmConfig.batch;

if (!llmReady) {
  console.log('[backfill] 没有可用的模型 key，跳过');
  process.exit(0);
}

console.log(`[backfill] 模型 ${llmConfig.model} · 本轮最多 ${limit} 条（只挑有字幕的）`);
const r = await fillMine({ limit });
for (const d of r.done) console.log(`  ✓ ${d.uid}/${d.bvid}${d.cached ? '（已存在）' : ''}`);
for (const f of r.failed) console.log(`  ✗ ${f.uid}/${f.bvid} ${f.error}`);
console.log(`[backfill] 完成：成功 ${r.done.length} · 失败 ${r.failed.length}`);
