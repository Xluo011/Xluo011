// 决策参考：把「当天各 UP 主的总结 + 动态 + 参考站晨报」归纳成一张可执行的卡片。
//
// 设计原则：
// 1) 分数、档位、分歧度由代码按固定公式计算，模型只写叙事与理由（可复算、防幻觉）；
// 2) 给"档位 + 触发条件 + 失效条件"，不给涨跌预测、不给具体仓位百分比；
// 3) 每条结论都能追溯到作者与视频。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from './cache.mjs';
import { chatJsonRetry } from './llm.mjs';
import { llmConfig } from './config.mjs';
import { ensureIndex, getReport, search } from './search.mjs';
import { readMineVideo } from './summarize.mjs';
import { closeOn, loadIndex, nextTradingDay } from './index-quote.mjs';

const DECISION_DIR = path.join(DATA_DIR, 'decisions');
const TIERS = ['空仓观望', '轻仓试错', '半仓跟随', '重仓参与'];

const dateOf = (ts) => new Date((ts + 8 * 3600) * 1000).toISOString().slice(0, 10);
const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

/** 只用"已经收盘"的日线：今天 15:00（北京）前，今天的盘中价不算。 */
function usableBars(bars) {
  const bj = new Date(Date.now() + 8 * 3600 * 1000);
  const today = bj.toISOString().slice(0, 10);
  const closed = bj.getUTCHours() >= 15;
  const out = {};
  for (const [d, c] of Object.entries(bars || {})) {
    if (d < today || (d === today && closed)) out[d] = c;
  }
  return out;
}

/**
 * 观点计分（纯函数，便于测试）。
 * stances: [{ author, market, action, source }]
 */
export function scoreStances(stances) {
  const byAuthor = new Map();
  for (const s of stances || []) {
    if (!s?.author) continue;
    const prev = byAuthor.get(s.author);
    // 同一个人：视频优先于动态；同源取先到的（调用方已按时间倒序）
    if (!prev || (prev.source === 'dynamic' && s.source === 'video')) byAuthor.set(s.author, s);
  }
  const list = [...byAuthor.values()];
  const bull = list.filter((s) => s.market === '看多').length;
  const bear = list.filter((s) => s.market === '看空').length;
  const neutral = list.filter((s) => s.market === '中性' || !s.market || s.market === '未明确').length;

  const actionScore = { 买入: 1, 加仓: 1, 持有: 0, 观望: 0, 减仓: -1, 卖出: -1 };
  const dirs = list.map((s) => actionScore[s.action] ?? 0);
  const actionAvg = dirs.length ? dirs.reduce((a, b) => a + b, 0) / dirs.length : 0;

  const directional = bull + bear;
  const total = list.length;
  // 按总人数归一：中性/未明确会把分数拉回 50，而不是被忽略
  const direction = total ? (bull - bear) / total : 0;
  const base = 50 + 35 * direction;
  const score = Math.round(clamp(base + actionAvg * 10, 0, 100));
  const divergence = total ? Number((1 - Math.abs(bull - bear) / total).toFixed(2)) : 1;

  return { score, bull, bear, neutral, total, divergence, directional, actionAvg: Number(actionAvg.toFixed(2)), stances: list };
}

/** 分数 + 分歧 → 档位（纯函数）。 */
export function tierFor(score, divergence = 0, sampleCount = 0) {
  let idx = score < 30 ? 0 : score < 45 ? 1 : score < 60 ? 2 : 3;
  let adjusted = false;
  if (divergence > 0.7 && idx > 0) {
    idx -= 1;
    adjusted = true;
  }
  const tier = TIERS[idx];
  const parts = [`情绪分 ${score}`];
  if (divergence > 0.7) parts.push(`分歧度 ${divergence} 偏高`);
  if (adjusted) parts.push('分歧过大降一档');
  if (sampleCount < 3) parts.push(`样本仅 ${sampleCount} 位作者，参考价值有限`);
  return { tier, index: idx, basis: parts.join(' · '), downgraded: adjusted, lowSample: sampleCount < 3 };
}

const SYSTEM = [
  '你是A股内容研究员，把多位UP主的观点归纳成「普通投资者的决策参考」。',
  '只做归纳、条件推演与风险提示；不预测涨跌、不推荐个股、不给具体仓位百分比。',
  '所有判断必须能对应到具体作者；作者之间冲突时并列写出，不要强行统一。',
  '输出单个 JSON 对象，不要代码块以外的解释。',
].join('\n');

function trim(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

/** 收集某日的素材：当天视频（每人取最新一条）+ 近两天动态 + 参考站晨报。 */
export async function collectMaterials(date) {
  await ensureIndex({ maxAgeMs: 30000 });
  const start = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 1000 - 8 * 3600;
  const end = start + 86399;

  const { groups } = await search({ type: 'all', limit: 500 });
  const todays = groups.videos.filter((v) => v.pub_ts >= start && v.pub_ts <= end);
  const byAuthor = new Map();
  for (const v of todays) if (!byAuthor.has(v.uid)) byAuthor.set(v.uid, v);

  const roster = JSON.parse(await fs.readFile(path.join(DATA_DIR, 'uppers.json'), 'utf8').catch(() => '[]'));
  const nameOf = new Map((Array.isArray(roster) ? roster : []).map((u) => [String(u.uid), u.name]));

  const authors = [];
  for (const v of byAuthor.values()) {
    const mine = await readMineVideo(v.uid, v.bvid);
    authors.push({
      uid: v.uid,
      name: nameOf.get(v.uid) || v.uid,
      bvid: v.bvid,
      title: v.title,
      url: v.url,
      pub_ts: v.pub_ts,
      summary: trim(mine?.summary || v.summary || '', 500),
      stance: mine?.stance || null,
      key_points: (mine?.key_points || []).slice(0, 4).map((p) => `${p.subject}：${p.statement}`),
    });
  }

  // 动态取"该交易日前后各一天"，避免给历史日期配上今天的动态
  const dyns = groups.dynamics.filter((d) => d.pub_ts >= start - 86400 && d.pub_ts <= end && d.text && d.text.length > 20);
  const dynByAuthor = new Map();
  for (const d of dyns.slice(0, 120)) {
    const arr = dynByAuthor.get(d.uid) || [];
    if (arr.length < 3) arr.push({ text: trim(d.text, 160), pub_ts: d.pub_ts, url: d.url });
    dynByAuthor.set(d.uid, arr);
  }
  const dynamics = [...dynByAuthor.entries()].map(([uid, items]) => ({
    name: nameOf.get(uid) || uid,
    items,
  }));

  return { date, authors, dynamics, report: getReport(date) };
}

export async function buildDecision({ date, force = false } = {}) {
  await fs.mkdir(DECISION_DIR, { recursive: true });
  const file = path.join(DECISION_DIR, `${date}.json`);
  if (!force) {
    try {
      const prev = JSON.parse(await fs.readFile(file, 'utf8'));
      if (prev?.headline) return { cached: true, data: prev };
    } catch {
      /* 没生成过 */
    }
  }

  const materials = await collectMaterials(date);
  if (!materials.authors.length) throw new Error(`${date} 没有可用素材（当天没有有字幕的视频）`);

  // 1) 规则计算的数字
  const videoStances = materials.authors
    .filter((a) => a.stance)
    .map((a) => ({ author: a.name, market: a.stance.market, action: a.stance.action, source: 'video' }));
  const baseStats = scoreStances(videoStances);
  const tierInfo = tierFor(baseStats.score, baseStats.divergence, baseStats.total);

  // 2) 让模型写叙事、条件、分歧说明（数字作为既定事实传进去）
  const authorBlocks = materials.authors
    .map(
      (a) =>
        `【${a.name}】${a.title}\n摘要：${a.summary || '（无）'}\n倾向：${a.stance ? `${a.stance.market}/${a.stance.action}/${a.stance.horizon}` : '未提取'}\n${
          a.key_points.length ? '要点：' + a.key_points.join('；') : ''
        }`
    )
    .join('\n\n');

  const dynBlocks = materials.dynamics
    .map((d) => `【${d.name}】\n` + d.items.map((i) => `· ${i.text}`).join('\n'))
    .join('\n');

  const reportExcerpt = trim(materials.report?.content || '', 1800);

  const prompt = `日期：${date}

【已由程序计算好的事实，不要改动这些数字】
· 统计作者数：${baseStats.total}（看多 ${baseStats.bull} / 中性 ${baseStats.neutral} / 看空 ${baseStats.bear}）
· 情绪分：${baseStats.score}/100（越高越乐观）
· 分歧度：${baseStats.divergence}（0 一致，1 完全对立）
· 建议档位：${tierInfo.tier}（${tierInfo.basis}）

【当天各作者视频摘要】
${authorBlocks}

【近两天动态摘录（可能碎片化，谨慎引用）】
${dynBlocks || '（无）'}

【参考站当天晨报（第三方整理，仅作对照，不要复述它的结论）】
${reportExcerpt || '（无）'}

请输出 JSON：
{
  "headline": "一句话结论，≤30字，例如：偏谨慎，缩量弱势下轻仓等信号",
  "narrative": "300-500字的市场叙事：今天大家在讲什么故事、核心矛盾是什么、谁在买谁在卖、最担心什么",
  "scenarios": [
    {"name":"乐观","trigger":"什么信号出现算乐观兑现","action":"这种情况下怎么做（档位，不给百分比）"},
    {"name":"中性","trigger":"...","action":"..."},
    {"name":"悲观","trigger":"...","action":"..."}
  ],
  "add_triggers": ["出现什么信号可以考虑提高参与度（3条，来自作者原文或共识）"],
  "cut_triggers": ["出现什么信号应该降低参与度（3条）"],
  "watch_list": ["接下来几天要盯的变量（3条：量能/主线/政策等）"],
  "invalidations": ["今天这个判断在什么情况下失效（2条）"],
  "dynamic_signals": [{"author":"作者名","stance":"看多|看空|中性|未明确","quote":"≤40字原文摘录"}],
  "confidence_note": "素材覆盖与局限：哪些人有素材、哪些人缺字幕、动态是否碎片化"
}
全部中文；不要出现具体个股；不要给百分比仓位。`;

  const { json, raw } = await chatJsonRetry(
    [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: prompt },
    ],
    { maxTokens: 6000 }
  );

  const fallback = !json || typeof json !== 'object';
  const doc = {
    date,
    generated_at: Date.now(),
    model: llmConfig.model,
    format_fallback: fallback,
    score: baseStats.score,
    bull: baseStats.bull,
    bear: baseStats.bear,
    neutral: baseStats.neutral,
    divergence: baseStats.divergence,
    tier: tierInfo.tier,
    tier_basis: tierInfo.basis,
    low_sample: tierInfo.lowSample,
    headline: fallback ? `${tierInfo.tier}（模型未按格式返回，已降级）` : String(json.headline || tierInfo.tier).slice(0, 60),
    narrative: fallback ? String(raw.content || '').slice(0, 3000) : String(json.narrative || ''),
    scenarios: fallback ? [] : Array.isArray(json.scenarios) ? json.scenarios.slice(0, 3) : [],
    add_triggers: fallback ? [] : Array.isArray(json.add_triggers) ? json.add_triggers.slice(0, 4) : [],
    cut_triggers: fallback ? [] : Array.isArray(json.cut_triggers) ? json.cut_triggers.slice(0, 4) : [],
    watch_list: fallback ? [] : Array.isArray(json.watch_list) ? json.watch_list.slice(0, 4) : [],
    invalidations: fallback ? [] : Array.isArray(json.invalidations) ? json.invalidations.slice(0, 3) : [],
    dynamic_signals: fallback ? [] : Array.isArray(json.dynamic_signals) ? json.dynamic_signals.slice(0, 8) : [],
    confidence_note: fallback ? '模型未按格式返回' : String(json.confidence_note || ''),
    material: {
      videos: materials.authors.length,
      dynamics: materials.dynamics.length,
      has_report: Boolean(materials.report),
    },
    sources: materials.authors.map((a) => ({
      name: a.name,
      uid: a.uid,
      bvid: a.bvid,
      title: a.title,
      url: a.url,
      pub_ts: a.pub_ts,
      stance: a.stance || null,
    })),
    usage: raw.usage || {},
    ms: raw.ms,
  };

  await fs.writeFile(file, JSON.stringify(doc, null, 2), 'utf8');
  return { cached: false, data: doc };
}

export async function readDecision(date) {
  try {
    return JSON.parse(await fs.readFile(path.join(DECISION_DIR, `${date}.json`), 'utf8'));
  } catch {
    return null;
  }
}

/** 最近一个有视频素材的日期（北京时间）。 */
export async function latestMaterialDate() {
  await ensureIndex({ maxAgeMs: 30000 });
  const { groups } = await search({ type: 'video', limit: 1 });
  const v = groups.videos[0];
  return v ? dateOf(v.pub_ts) : null;
}

export async function listDecisions(limit = 60) {
  let files = [];
  try {
    files = await fs.readdir(DECISION_DIR);
  } catch {
    return [];
  }
  const out = [];
  for (const f of files) {
    if (!f.endsWith('.json')) continue;
    try {
      const doc = JSON.parse(await fs.readFile(path.join(DECISION_DIR, f), 'utf8'));
      out.push({
        date: doc.date,
        tier: doc.tier,
        score: doc.score,
        divergence: doc.divergence,
        headline: doc.headline,
        generated_at: doc.generated_at,
      });
    } catch {
      /* 忽略坏文件 */
    }
  }
  return out.sort((a, b) => (a.date < b.date ? 1 : -1)).slice(0, limit);
}

/**
 * 回测：把历史档位与次日上证涨跌对比。
 * 判定口径（写死，避免事后调整）：
 *   空仓观望 / 轻仓试错 → 防御，次日涨幅 ≤ +0.3% 记为"对"
 *   半仓跟随          → 中性，次日 |涨跌| ≤ 0.8% 记为"对"
 *   重仓参与          → 进攻，次日涨幅 ≥ +0.3% 记为"对"
 */
export async function backtest() {
  const docs = await listDecisions(500);
  const index = await loadIndex().catch(() => null);
  if (!index?.bars) return { rows: [], stats: null, error: '暂时拿不到上证指数数据' };

  const rows = [];
  const bars = usableBars(index.bars);
  for (const d of docs.reverse()) {
    const base = closeOn(bars, d.date);
    const next = nextTradingDay(bars, base?.date || d.date);
    if (!base || !next) continue;
    const change = ((next.close - base.close) / base.close) * 100;
    let expect;
    let hit;
    if (d.tier === '重仓参与') {
      expect = '进攻';
      hit = change >= 0.3;
    } else if (d.tier === '半仓跟随') {
      expect = '震荡';
      hit = Math.abs(change) <= 0.8;
    } else {
      expect = '防御';
      hit = change <= 0.3;
    }
    rows.push({
      date: d.date,
      tier: d.tier,
      score: d.score,
      headline: d.headline,
      base_date: base.date,
      base_close: base.close,
      next_date: next.date,
      next_close: next.close,
      next_change: Number(change.toFixed(2)),
      expect,
      hit,
    });
  }

  const hits = rows.filter((r) => r.hit).length;
  const byTier = {};
  for (const tier of TIERS) {
    const sub = rows.filter((r) => r.tier === tier);
    if (!sub.length) continue;
    byTier[tier] = {
      count: sub.length,
      hit: sub.filter((r) => r.hit).length,
      rate: Number(((sub.filter((r) => r.hit).length / sub.length) * 100).toFixed(0)),
      avg_change: Number((sub.reduce((a, r) => a + r.next_change, 0) / sub.length).toFixed(2)),
    };
  }

  return {
    rows,
    stats: {
      count: rows.length,
      hit: hits,
      rate: rows.length ? Number(((hits / rows.length) * 100).toFixed(0)) : 0,
      by_tier: byTier,
      index_fetched_at: index.fetched_at,
    },
  };
}
