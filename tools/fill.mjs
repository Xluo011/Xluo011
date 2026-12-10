// 定时任务里补齐「我的总结」：直接调用库函数，不依赖本地 HTTP 服务。
// 用法：node tools/fill.mjs --limit 6
import { fillMine } from '../lib/summarize.mjs';
import { llmReady, llmConfig } from '../lib/config.mjs';

const args = process.argv.slice(2);
const i = args.indexOf('--limit');
const limit = i >= 0 ? Number(args[i + 1]) || llmConfig.batch : llmConfig.batch;

if (!llmReady) {
  console.log('[fill] 没有可用的模型 key（BANDAO_API_KEY），跳过生成');
  process.exit(0);
}

console.log(`[fill] 模型 ${llmConfig.model}，本轮最多 ${limit} 条`);
const r = await fillMine({ limit });
for (const d of r.done) console.log(`  ✓ ${d.uid}/${d.bvid}${d.cached ? '（已存在）' : ''}`);
for (const f of r.failed) console.log(`  ✗ ${f.uid}/${f.bvid} ${f.error}`);
console.log(`[fill] 完成：成功 ${r.done.length} · 失败 ${r.failed.length}`);
