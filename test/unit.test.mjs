// 单元测试：node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('定时器按北京时间触发，与机器时区无关', async () => {
  const { nextRunAt, formatLocal } = await import('../lib/schedule.mjs');
  const start = Date.UTC(2026, 11, 10, 0, 0); // 2026-12-10 08:00 北京时间
  const first = nextRunAt(start, ['08:30', '15:30']);
  assert.equal(formatLocal(first), '2026-12-10 08:30');
  const second = nextRunAt(first, ['08:30', '15:30']);
  assert.equal(formatLocal(second), '2026-12-10 15:30');
  const nextDay = nextRunAt(second, ['08:30', '15:30']);
  assert.equal(formatLocal(nextDay), '2026-12-11 08:30');
});

test('定时器在跨日边界也正确', async () => {
  const { nextRunAt, formatLocal } = await import('../lib/schedule.mjs');
  const lateNight = Date.UTC(2026, 11, 10, 15, 0); // 北京时间 23:00
  assert.equal(formatLocal(nextRunAt(lateNight, ['08:30', '15:30'])), '2026-12-11 08:30');
});

test('脑图归一化限制层级与分支数', async () => {
  const { normalizeMindmap } = await import('../lib/summarize.mjs');
  let deep = { name: 'L0' };
  for (let i = 1; i <= 8; i++) deep = { name: `L${i}`, children: [deep] };
  const norm = normalizeMindmap(deep);
  let depth = 0;
  let cur = norm;
  while (cur.children?.length) {
    cur = cur.children[0];
    depth += 1;
  }
  assert.ok(depth <= 5, `深度应 ≤5，实际 ${depth}`);

  const wide = { name: 'root', children: Array.from({ length: 20 }, (_, i) => ({ name: `c${i}` })) };
  assert.equal(normalizeMindmap(wide).children.length, 8);
});

test('宽松 JSON 解析能处理代码块与前后说明', async () => {
  const { parseJsonLoose } = await import('../lib/llm.mjs');
  assert.deepEqual(parseJsonLoose('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonLoose('好的，结果如下：\n```json\n{"a":2}\n```\n以上。'), { a: 2 });
  assert.deepEqual(parseJsonLoose('前言 {"a":3} 后记'), { a: 3 });
  assert.throws(() => parseJsonLoose('not json'));
});

test('决策打分：中性会把分数拉回 50，分歧度按总人数算', async () => {
  const { scoreStances, tierFor } = await import('../lib/decision.mjs');

  const bullish = scoreStances([
    { author: 'A', market: '看多', action: '买入', source: 'video' },
    { author: 'B', market: '看多', action: '加仓', source: 'video' },
  ]);
  assert.equal(bullish.score, 95, `2 人看多买入应为 50+35+10=95，实际 ${bullish.score}`);
  assert.equal(bullish.divergence, 0);

  const mixed = scoreStances([
    { author: 'A', market: '中性', action: '观望', source: 'video' },
    { author: 'B', market: '中性', action: '持有', source: 'video' },
    { author: 'C', market: '中性', action: '观望', source: 'video' },
    { author: 'D', market: '中性', action: '持有', source: 'video' },
    { author: 'E', market: '看空', action: '减仓', source: 'video' },
  ]);
  // 50 + 35*(-1/5) + 10*(-1/5) = 41
  assert.equal(mixed.score, 41, `4 中 1 空应为 41，实际 ${mixed.score}`);
  assert.equal(mixed.divergence, 0.8);

  // 分歧度 > 0.7 时降一档：41 分本来轻仓，降为空仓
  assert.equal(tierFor(mixed.score, mixed.divergence, mixed.total).tier, '空仓观望');
  assert.equal(tierFor(75, 0.2, 5).tier, '重仓参与');
  assert.equal(tierFor(20, 0, 5).tier, '空仓观望');
  assert.equal(tierFor(50, 0, 2).lowSample, true);
});

test('同一个人多条素材只算一次，视频优先于动态', async () => {
  const { scoreStances } = await import('../lib/decision.mjs');
  const s = scoreStances([
    { author: 'A', market: '看空', action: '卖出', source: 'dynamic' },
    { author: 'A', market: '看多', action: '买入', source: 'video' },
    { author: 'B', market: '中性', action: '观望', source: 'video' },
  ]);
  assert.equal(s.total, 2, '应按人去重');
  assert.equal(s.bull, 1);
  assert.equal(s.bear, 0);
});

test('搜索能跨视频/动态/日报命中，并按日期过滤', async () => {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bili-search-'));
  const cacheDir = path.join(tmp, 'cache');
  await fs.mkdir(cacheDir, { recursive: true });
  const write = (name, key, data) =>
    fs.writeFile(path.join(cacheDir, name), JSON.stringify({ key, ts: Date.now(), data }), 'utf8');

  await write(
    'a.json',
    '/api/uppers/111/videos?limit=30&offset=0',
    [{ bvid: 'BV1', uid: '111', title: '供应链的机会', pub_ts: 1796860800, summary: '讲保密模式', play: 1, url: 'https://www.bilibili.com/video/BV1' }]
  );
  await write('b.json', '/api/uppers/111/dynamics?limit=30&offset=0', [
    { dyn_id: 'd1', type: 'TEXT', text: '今天又是缩量', pub_ts: 1796860800 },
  ]);
  await write('c.json', '/api/summaries?limit=2', [
    { id: 9, date: '2026-12-10', period: 'morning', content: '# 日报\n今天缩量普跌', model: 'm', created_ts: 1796860800 },
  ]);

  process.env.BILI_DATA_DIR = tmp;
  const mod = await import(`../lib/search.mjs?t=${Date.now()}`);
  await mod.ensureIndex({ maxAgeMs: 0, dir: cacheDir });
  const all = await mod.search({ q: '缩量' });
  assert.equal(all.total, 2, `期望 2 条，实际 ${all.total}`);
  assert.equal(all.groups.dynamics.length, 1);
  assert.equal(all.groups.reports.length, 1);

  const videoOnly = await mod.search({ q: '供应链', type: 'video' });
  assert.equal(videoOnly.groups.videos.length, 1);
  assert.equal(videoOnly.groups.dynamics.length, 0);

  const outOfRange = await mod.search({ q: '供应链', from: '2027-01-01' });
  assert.equal(outOfRange.total, 0);

  await fs.rm(tmp, { recursive: true, force: true });
  delete process.env.BILI_DATA_DIR;
});
