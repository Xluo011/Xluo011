// 冒烟测试：需要先启动 server.mjs（默认 8787）。
// 用法：node test/smoke.mjs   [BASE=http://127.0.0.1:8787]
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BASE = process.env.BASE || 'http://127.0.0.1:8787';

let passed = 0;
let failed = 0;

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`  ✗ ${name}\n      ${err?.message || err}`);
  }
}

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => null);
  return { res, body };
}

async function main() {
  console.log(`[smoke] 目标 ${BASE}\n`);

  await check('健康检查', async () => {
    const { res, body } = await getJson(`${BASE}/api/health`);
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);
  });

  await check('名单返回 9 位且含关键 uid', async () => {
    const { res, body } = await getJson(`${BASE}/api/uppers`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(body), '应为数组');
    assert.equal(body.length, 9, `期望 9 位，实际 ${body.length}`);
    const uids = body.map((u) => String(u.uid));
    for (const uid of ['525121722', '11473291', '3546929266952873', '504018708']) {
      assert.ok(uids.includes(uid), `缺少 ${uid}`);
    }
    const first = body[0];
    assert.ok(first.name, '缺少 name');
    assert.match(first.space, /^https:\/\/space\.bilibili\.com\/\d+$/, 'space 链接格式不对');
  });

  await check('未知 UP 主的视频列表不报错（空数组或 502 可接受）', async () => {
    const { res, body } = await getJson(`${BASE}/api/uppers/399999999/videos?limit=1`);
    assert.ok([200, 502].includes(res.status), `意外状态 ${res.status}`);
    if (res.status === 200) assert.ok(Array.isArray(body));
  });

  await check('视频列表包含 title/url/pub_ts/bv', async () => {
    const { res, body } = await getJson(`${BASE}/api/uppers/525121722/videos?limit=3`);
    assert.equal(res.status, 200);
    assert.ok(Array.isArray(body) && body.length > 0, '视频列表为空');
    for (const v of body) {
      assert.ok(v.title, '缺 title');
      assert.ok(v.url.startsWith('https://www.bilibili.com/video/'), `url 异常: ${v.url}`);
      assert.ok(v.pub_ts > 0, '缺 pub_ts');
      assert.match(v.bv, /^BV[0-9A-Za-z]+$/, `BV 提取失败: ${v.bv}`);
    }
  });

  await check('有精读的视频返回完整结构', async () => {
    const list = (await getJson(`${BASE}/api/uppers/11473291/videos?limit=10`)).body;
    const withSummary = asArray(list).find((v) => v.summary) || asArray(list)[0];
    assert.ok(withSummary, '没有可用视频');
    const { res, body } = await getJson(
      `${BASE}/api/video/${withSummary.uid}/${encodeURIComponent(withSummary.bvid)}`
    );
    assert.equal(res.status, 200);
    assert.ok(body.meta?.title, '缺 meta.title');
    assert.ok(body.reading, '缺 reading');
    assert.ok(['complete', 'partial', 'pending', 'running', 'no_subtitle', 'not_started'].includes(body.reading.status));
    if (body.reading.status === 'complete') {
      assert.ok(body.reading.chunks.length > 0, 'complete 但 chunks 为空');
      const withPoints = body.reading.chunks.find((c) => (c.points || []).length);
      assert.ok(withPoints, '没有一个段落带 points');
      assert.ok(body.reading.transcript.length > 100, '字幕原文过短');
    }
  });

  await check('非法 uid 返回 400', async () => {
    const res = await fetch(`${BASE}/api/uppers/abc/videos?limit=1`);
    assert.equal(res.status, 400);
  });

  await check('写操作被拒绝（405）', async () => {
    const res = await fetch(`${BASE}/api/crawl`, { method: 'POST', body: '{}' });
    assert.equal(res.status, 405);
  });

  await check('未知接口返回 404', async () => {
    const res = await fetch(`${BASE}/api/nope`);
    assert.equal(res.status, 404);
  });

  await check('首页与前端路由返回 HTML', async () => {
    for (const p of ['/', '/upper/525121722', '/video/11473291/av117756494090593']) {
      const res = await fetch(BASE + p);
      assert.equal(res.status, 200, `${p} 状态 ${res.status}`);
      const html = await res.text();
      assert.match(html, /<div id="app">/, `${p} 没有返回 index.html`);
    }
  });

  await check('搜索接口能命中缓存内容', async () => {
    const { res, body } = await getJson(`${BASE}/api/search?q=${encodeURIComponent('缩量')}`);
    assert.equal(res.status, 200);
    assert.ok(body.total > 0, '应有命中');
    assert.ok(Array.isArray(body.groups.videos) && Array.isArray(body.groups.dynamics) && Array.isArray(body.groups.reports));
  });

  await check('搜索支持日期过滤（未来日期应无结果）', async () => {
    const { res, body } = await getJson(`${BASE}/api/search?q=${encodeURIComponent('市场')}&from=2030-01-01&to=2030-01-02`);
    assert.equal(res.status, 200);
    assert.equal(body.total, 0);
  });

  await check('晨报列表与单期详情', async () => {
    const list = await getJson(`${BASE}/api/report/list?limit=5`);
    assert.equal(list.res.status, 200);
    assert.ok(Array.isArray(list.body) && list.body.length > 0, '晨报列表为空');
    const date = list.body[0].date;
    const one = await getJson(`${BASE}/api/report?date=${date}`);
    assert.equal(one.res.status, 200);
    assert.equal(one.body.date, date);
    assert.ok(one.body.reference?.content?.length > 100, '参考站晨报正文缺失');
  });

  await check('未生成自建总结的视频返回 404', async () => {
    const res = await fetch(`${BASE}/api/mine/video/525121722/BV00000000`);
    assert.equal(res.status, 404);
  });

  await check('本地写接口参数校验（非法 date / winner）', async () => {
    const badDate = await fetch(`${BASE}/api/mine/report?date=2026-13-99`, { method: 'POST', body: '{}' });
    assert.equal(badDate.status, 400, `date 校验应 400，实际 ${badDate.status}`);
    const badVote = await fetch(`${BASE}/api/votes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ target: 'video', id: 'x/y', winner: 'z' }),
    });
    assert.equal(badVote.status, 400, `winner 校验应 400，实际 ${badVote.status}`);
  });

  await check('用量与定时状态可读', async () => {
    const usage = await getJson(`${BASE}/api/usage`);
    assert.equal(usage.res.status, 200);
    assert.ok(usage.body.index.videos > 0, '索引应有视频');
    const sch = await getJson(`${BASE}/api/schedule`);
    assert.equal(sch.res.status, 200);
    assert.equal(sch.body.times.length, 2);
    assert.ok(sch.body.next_at > Date.now(), '下次触发时间应大于当前');
  });

  await check('上游不可用时回退磁盘缓存（X-Cache: stale）', async () => {
    const port = 8911;
    const child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
      env: {
        ...process.env,
        PORT: String(port),
        MIRROR_BASE: 'http://127.0.0.1:1',
        MIRROR_TIMEOUT: '1500',
        CACHE_TTL_MS: '1',
      },
      // 沙箱下 stdio: 'pipe' 会 EPERM，这里用 ignore，靠轮询 /api/health 判断就绪
      stdio: 'ignore',
    });
    try {
      await waitReady(port);
      const res = await fetch(`http://127.0.0.1:${port}/api/uppers`);
      assert.equal(res.status, 200, `状态 ${res.status}`);
      assert.equal(res.headers.get('x-cache'), 'stale', `X-Cache=${res.headers.get('x-cache')}`);
      const body = await res.json();
      assert.equal(body.length, 9);
    } finally {
      child.kill();
    }
  });

  console.log(`\n[smoke] 通过 ${passed} 项，失败 ${failed} 项`);
  if (failed > 0) process.exit(1);
}

function asArray(v) {
  return Array.isArray(v) ? v : [];
}

function waitReady(port) {
  const deadline = Date.now() + 15000;
  return (async () => {
    while (Date.now() < deadline) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (res.ok) return;
      } catch {
        /* 还没起来 */
      }
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(`备用实例（端口 ${port}）启动超时`);
  })();
}

main().catch((err) => {
  console.error('[smoke] 执行失败：' + (err?.message || err));
  process.exit(1);
});
