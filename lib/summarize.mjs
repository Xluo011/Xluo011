// 自建总结：视频级 + 日报级，输出结构化 JSON 与思维导图树。
// 输入只来自本地缓存（必要时回源一次），参考站内容只读、不改动。
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { DATA_DIR, diskGet, diskPut, keyFor } from './cache.mjs';
import { chatJsonRetry, ensureMineDirs, LlmError } from './llm.mjs';
import { llmConfig } from './config.mjs';
import * as src from './source.mjs';
import { ensureIndex, search } from './search.mjs';

const MINE_DIR = path.join(DATA_DIR, 'mine');
const VIDEO_DIR = path.join(MINE_DIR, 'videos');
const REPORT_DIR = path.join(MINE_DIR, 'reports');

const MAX_TRANSCRIPT = 12000;
const MAX_POINTS = 12;

const sha1 = (s) => createHash('sha1').update(String(s)).digest('hex');

const videoFile = (uid, bvid) => path.join(VIDEO_DIR, `${uid}_${bvid}.json`);
const reportFile = (date) => path.join(REPORT_DIR, `${date}.json`);

async function readJson(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

async function writeJson(file, obj) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(obj, null, 2), 'utf8');
}

/** 读缓存里的精读；没有就回源一次并落缓存。 */
export async function loadReading(uid, bvid) {
  const keyPath = `/api/uppers/${uid}/videos/${encodeURIComponent(bvid)}/reading`;
  const key = keyFor(keyPath);
  const hit = await diskGet(key);
  if (hit?.data) return hit.data;
  const data = await src.getReading(uid, bvid);
  await diskPut(key, keyPath, data).catch(() => {});
  return data;
}

function trimTranscript(text, max = MAX_TRANSCRIPT) {
  const s = String(text || '').trim();
  if (s.length <= max) return { text: s, truncated: false };
  const head = Math.floor(max * 0.6);
  const tail = max - head;
  return { text: `${s.slice(0, head)}\n\n……（中间省略 ${s.length - max} 字）……\n\n${s.slice(-tail)}`, truncated: true };
}

/** 脑图归一化：限制层级与分支数，保证前端能画。 */
export function normalizeMindmap(node, depth = 0, limits = { depth: 5, children: 8 }) {
  const name = String(node?.name ?? node?.title ?? '').trim().slice(0, 60) || (depth === 0 ? '思维导图' : '要点');
  const rawChildren = Array.isArray(node?.children) ? node.children : [];
  const children = depth >= limits.depth
    ? []
    : rawChildren
        .filter(Boolean)
        .slice(0, limits.children)
        .map((c) => normalizeMindmap(c, depth + 1, limits))
        .filter((c) => c.name);
  return children.length ? { name, children } : { name };
}

/** 模型没给脑图（或给了空树）时，用要点拼一棵，避免「思维导图」页空白。 */
export function ensureMindmap(rawMindmap, keyPoints, title, { usedFallbackPoints = true } = {}) {
  const mm = normalizeMindmap(rawMindmap || { name: title });
  if (mm.children?.length) return mm;
  const kids = (Array.isArray(keyPoints) ? keyPoints : [])
    .slice(0, 4)
    .map((p) => {
      const subject = String(p?.subject || '要点').slice(0, 14);
      const statement = String(p?.statement || '').slice(0, 24);
      return statement ? { name: subject, children: [{ name: statement }] } : { name: subject };
    })
    .filter((k) => k.name);
  if (!kids.length) return mm;
  return usedFallbackPoints ? { name: String(title || '要点').slice(0, 20), children: kids, auto: true } : mm;
}

const VIDEO_SYSTEM = [
  '你是A股投资内容分析师，只做客观信息整理，不给投资建议。',
  '严格依据给定的视频字幕与要点，禁止编造数字、个股或事件；字幕没提到就写“未明确”。',
  '区分“作者观点”与“客观事实”。输出必须是单个 JSON 对象，不要 Markdown 代码块以外的解释。',
].join('\n');

/** 先正常请求；拿不到合法 JSON 就带“只输出 JSON”的提醒重试一次。 */
async function askJsonWithRetry(messages, { maxTokens = 4000, temperature = 0.3 } = {}) {
  return chatJsonRetry(messages, { maxTokens, temperature });
}

const VIDEO_USER_TEMPLATE = `请把这条 UP 主视频整理成结构化笔记。

【UP主】{name}（uid {uid}）
【标题】{title}
【发布时间】{date}
【播放量】{play}

【参考站已提取的要点（仅作参考，可能不全）】
{points}

【字幕原文（可能被截断）】
{transcript}

输出 JSON，字段如下：
{
  "summary": "300-500字的完整中文概述：作者讲了什么、怎么论证的、结论是什么",
  "key_points": [
    {"subject":"要点标题(≤12字)", "statement":"作者的判断", "evidence":"作者给出的依据/数字/事实", "horizon":"期限(近期/中期/长期/未明确)", "risk":"作者提到的风险或反例(没有就写未明确)"}
  ],
  "stance": {"market":"看多|中性|看空|未明确", "action":"买入|加仓|持有|减仓|卖出|观望|未明确", "horizon":"期限，未明确就写未明确"},
  "mindmap": {"name":"视频主题(≤14字)", "children":[{"name":"分支(≤12字)","children":[{"name":"要点(≤20字)"}]}]},
  "warnings": ["需要提醒读者注意的地方，比如字幕缺失、数字口径不明"]
}

要求：key_points 3-6 条；mindmap 2-4 个分支、每分支 2-4 个要点；全部用中文。`;

function formatPoints(points) {
  if (!Array.isArray(points) || !points.length) return '（无）';
  return points
    .slice(0, MAX_POINTS)
    .map((p, i) => `${i + 1}. ${p?.subject || ''}｜${p?.statement || ''}${p?.reasoning ? `（依据：${p.reasoning.slice(0, 120)}）` : ''}`)
    .join('\n');
}

export async function summarizeVideo({ uid, bvid, name = '', force = false }) {
  await ensureMineDirs();
  const file = videoFile(uid, bvid);

  const reading = await loadReading(uid, bvid);
  const video = reading?.video || {};
  const transcript = String(reading?.transcript || '');
  if (!transcript.trim()) {
    throw new LlmError('这条视频没有字幕原文，无法生成总结', 'NO_TRANSCRIPT');
  }

  const hash = sha1(transcript);
  const prev = await readJson(file);
  if (!force && prev && prev.transcript_sha1 === hash && prev.summary) {
    return { cached: true, data: prev };
  }

  const points = (reading?.chunks || []).flatMap((c) => (Array.isArray(c?.points) ? c.points : []));
  const { text, truncated } = trimTranscript(transcript);
  const dateStr = video.pub_ts ? new Date(video.pub_ts * 1000).toISOString().slice(0, 10) : '未知';

  const prompt = VIDEO_USER_TEMPLATE.replace('{name}', name || '未知UP主')
    .replace('{uid}', uid)
    .replace('{title}', video.title || '(无标题)')
    .replace('{date}', dateStr)
    .replace('{play}', String(video.play ?? '未知'))
    .replace('{points}', formatPoints(points))
    .replace('{transcript}', text);

  const { json, raw } = await askJsonWithRetry(
    [
      { role: 'system', content: VIDEO_SYSTEM },
      { role: 'user', content: prompt },
    ],
    { maxTokens: 3000 }
  );

  const fallback = !json || typeof json !== 'object';
  const keyPoints = fallback ? [] : Array.isArray(json.key_points) ? json.key_points.slice(0, 8) : [];
  const payload = {
    uid: String(uid),
    bvid,
    title: video.title || '',
    pub_ts: video.pub_ts || 0,
    model: llmConfig.model,
    generated_at: Date.now(),
    transcript_sha1: hash,
    transcript_chars: transcript.length,
    truncated,
    format_fallback: fallback,
    summary: fallback ? String(raw.content || '').slice(0, 4000) : String(json.summary || ''),
    key_points: keyPoints,
    stance: fallback ? { market: '未明确', action: '未明确', horizon: '未明确' } : json.stance || { market: '未明确', action: '未明确', horizon: '未明确' },
    mindmap: ensureMindmap(fallback ? null : json.mindmap, keyPoints, video.title || '视频要点'),
    warnings: fallback ? ['模型未按要求返回 JSON，已降级为纯文本'] : Array.isArray(json.warnings) ? json.warnings.slice(0, 5) : [],
    usage: raw.usage || {},
    ms: raw.ms,
  };

  await writeJson(file, payload);
  return { cached: false, data: payload };
}

export async function readMineVideo(uid, bvid) {
  return readJson(videoFile(uid, bvid));
}

const REPORT_SYSTEM = [
  '你是投资内容研究员。把多份 UP 主观点整理成一份当日综述，只做归纳，不推荐个股，不给操作建议。',
  '所有结论都要能对应到具体作者；作者之间冲突时并列写出，不要强行统一。',
  '输出单个 JSON 对象。',
].join('\n');

export async function summarizeReport({ date, force = false }) {
  await ensureMineDirs();
  const file = reportFile(date);
  const prev = await readJson(file);
  if (!force && prev?.summary) return { cached: true, data: prev };

  await ensureIndex({ maxAgeMs: 30000 });

  // 北京时间的自然日窗口：UTC 前一日 16:00 起算
  const start = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10)) / 1000 - 8 * 3600;
  const end = start + 86399;

  const { groups } = await search({ type: 'video', limit: 200 });
  const todays = groups.videos.filter((v) => v.pub_ts >= start && v.pub_ts <= end);
  if (!todays.length) {
    const latest = groups.videos[0];
    const hint = latest
      ? `最近有素材的一天是 ${new Date((latest.pub_ts + 8 * 3600) * 1000).toISOString().slice(0, 10)}（${latest.title}）`
      : '缓存里还没有任何视频素材';
    throw new LlmError(`当天（${date}）没有可用的视频素材；${hint}`, 'NO_MATERIAL');
  }

  const roster = await readJson(path.join(DATA_DIR, 'uppers.json'));
  const nameOf = new Map((Array.isArray(roster) ? roster : []).map((u) => [String(u.uid), u.name]));

  const blocks = [];
  for (const v of todays.slice(0, 20)) {
    const mine = await readJson(videoFile(v.uid, v.bvid));
    const body = (mine?.summary || v.summary || '').slice(0, 700);
    if (!body) continue;
    blocks.push(
      `【${nameOf.get(v.uid) || v.uid}】${v.title}\n${body}${mine?.stance ? `\n（自评倾向：${mine.stance.market}/${mine.stance.action}）` : ''}`
    );
  }
  if (!blocks.length) throw new LlmError('当天素材都没有正文', 'NO_MATERIAL');

  const prompt = `日期：${date}
以下是当天各 UP 主视频的摘要，请整理成一份当日综述。

${blocks.join('\n\n')}

输出 JSON：
{
  "summary": "500-700字综述：今日主线、分歧点、共同预期",
  "mainline": "一句话概括今天的主线",
  "consensus": [{"point":"共识", "sources":["作者名"]}],
  "divergence": [{"point":"分歧", "sides":["A方看法","B方看法"]}],
  "actions": [{"author":"作者名", "stance":"看多/看空/中性", "action":"买入/加仓/持有/减仓/卖出/观望/未明确"}],
  "mindmap": {"name":"${date} 观点主线","children":[{"name":"分支","children":[{"name":"要点"}]}]},
  "warnings": ["口径或数据上的提醒"]
}
全部中文；没有明确表态的作者不要编造倾向。`;

  const { json, raw } = await askJsonWithRetry(
    [
      { role: 'system', content: REPORT_SYSTEM },
      { role: 'user', content: prompt },
    ],
    { maxTokens: 6000 }
  );

  const fallback = !json || typeof json !== 'object';
  const payload = {
    date,
    model: llmConfig.model,
    generated_at: Date.now(),
    material_count: blocks.length,
    format_fallback: fallback,
    summary: fallback ? String(raw.content || '').slice(0, 6000) : String(json.summary || ''),
    mainline: fallback ? '' : String(json.mainline || ''),
    consensus: fallback ? [] : Array.isArray(json.consensus) ? json.consensus.slice(0, 6) : [],
    divergence: fallback ? [] : Array.isArray(json.divergence) ? json.divergence.slice(0, 6) : [],
    actions: fallback ? [] : Array.isArray(json.actions) ? json.actions.slice(0, 20) : [],
    mindmap: ensureMindmap(fallback ? null : json.mindmap, fallback ? [] : Array.isArray(json.consensus) ? json.consensus : [], `${date} 观点主线`),
    warnings: fallback ? ['模型未按要求返回 JSON'] : Array.isArray(json.warnings) ? json.warnings.slice(0, 5) : [],
    usage: raw.usage || {},
    ms: raw.ms,
  };

  await writeJson(file, payload);
  return { cached: false, data: payload };
}

export async function readMineReport(date) {
  return readJson(reportFile(date));
}

/** 还没有自建总结、但有字幕可用的视频。 */
export async function listPending(limit = llmConfig.batch) {
  await ensureIndex({ maxAgeMs: 30000 });
  const { groups } = await search({ type: 'video', limit: 500 });
  const out = [];
  for (const v of groups.videos) {
    if (out.length >= limit) break;
    const mine = await readJson(videoFile(v.uid, v.bvid));
    if (mine?.summary) continue;
    const key = keyFor(`/api/uppers/${v.uid}/videos/${encodeURIComponent(v.bvid)}/reading`);
    const hit = await diskGet(key);
    if (!hit?.data?.transcript) continue;
    out.push(v);
  }
  return out;
}

/** 批量补齐（定时任务用）。 */
export async function fillMine({ limit = llmConfig.batch, force = false, onProgress } = {}) {
  const pending = await listPending(limit);
  const done = [];
  const failed = [];
  for (const v of pending) {
    try {
      const r = await summarizeVideo({ uid: v.uid, bvid: v.bvid, force });
      done.push({ uid: v.uid, bvid: v.bvid, cached: r.cached });
    } catch (err) {
      failed.push({ uid: v.uid, bvid: v.bvid, error: String(err?.message || err) });
    }
    onProgress?.({ uid: v.uid, bvid: v.bvid });
  }
  return { total: pending.length, done, failed };
}

/* -------------------------------- 对比打分 -------------------------------- */

const VOTES_FILE = path.join(MINE_DIR, 'votes.json');

export async function readVotes() {
  const data = await readJson(VOTES_FILE);
  return Array.isArray(data?.items) ? data.items : [];
}

export async function addVote({ target, id, winner, note = '' }) {
  const items = await readVotes();
  items.unshift({ target, id, winner, note: String(note).slice(0, 200), at: Date.now() });
  await fs.mkdir(MINE_DIR, { recursive: true });
  await fs.writeFile(VOTES_FILE, JSON.stringify({ items: items.slice(0, 500) }, null, 2), 'utf8');
  return items;
}

export function voteStats(items) {
  const s = { a: 0, b: 0, tie: 0, total: 0 };
  for (const it of items) {
    if (it.winner in s) s[it.winner] += 1;
    s.total += 1;
  }
  return s;
}
