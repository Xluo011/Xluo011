// 一键预抓的 CLI：node sync.mjs [--videos 20] [--readings 10] [--dynamics 60] [--only uid] [--force]
import { runSync } from './lib/sync.mjs';

const argv = process.argv.slice(2);
const numArg = (name, def) => {
  const i = argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(argv[i + 1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : def;
};
const strArg = (name) => (argv.includes(`--${name}`) ? String(argv[argv.indexOf(`--${name}`) + 1] || '') : '');

const opts = {
  videos: numArg('videos', 20),
  readings: numArg('readings', 10),
  dynamics: numArg('dynamics', 60),
  only: strArg('only'),
  force: argv.includes('--force'),
};

console.log(`[sync] 数据源 ${process.env.MIRROR_BASE || 'https://82.157.178.52:10000'}`);
console.log(`[sync] 每人视频 ${opts.videos} 条 / 精读 ${opts.readings} 条 / 动态 ${opts.dynamics} 条${opts.force ? '（强制刷新）' : ''}`);

runSync(opts)
  .then((stat) => {
    console.log('\n[sync] 完成');
    console.log(
      `  名单 ${stat.uppers} 位 · 视频 ${stat.videos} 条 · 动态 ${stat.dynamics} 条 · 新抓精读 ${stat.readings} 条 · 命中缓存 ${stat.readingSkipped} 条 · 失败 ${stat.failed}`
    );
    if (stat.errors.length) {
      console.log('  失败明细：');
      for (const e of stat.errors.slice(0, 20)) console.log('   - ' + e);
    }
  })
  .catch((err) => {
    console.error('[sync] 失败：' + (err?.message || err));
    process.exit(1);
  });
