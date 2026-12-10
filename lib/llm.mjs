// OpenAI 兼容 chat 封装：超时、重试、宽松 JSON 解析、token 记账。
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { apiKey, llmConfig } from './config.mjs';
import { DATA_DIR, readJsonFile, writeJsonFile } from './cache.mjs';

const USAGE_FILE = path.join(DATA_DIR, 'mine', 'usage.json');

export class LlmError extends Error {
  constructor(message, code = 'LLM_ERROR') {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}

/** 宽松 JSON 解析：允许 ```json 包裹、前后有解释文字、以及“JSON 套 JSON”。 */
export function parseJsonLoose(text) {
  if (typeof text !== 'string') throw new LlmError('空响应', 'EMPTY');
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const body = fenced ? fenced[1] : text;
  const first = body.indexOf('{');
  const last = body.lastIndexOf('}');
  const candidate = first >= 0 && last > first ? body.slice(first, last + 1) : body;
  let obj = JSON.parse(candidate);

  // 有些模型会把整个 JSON 塞进 summary 字段里，再解一层
  if (obj && typeof obj === 'object' && typeof obj.summary === 'string' && obj.summary.trim().startsWith('{')) {
    try {
      const inner = JSON.parse(obj.summary);
      if (inner && typeof inner === 'object') obj = { ...obj, ...inner };
    } catch {
      /* 解不开就保持原样 */
    }
  }
  return obj;
}

async function recordUsage(patch) {
  try {
    const cur = await readJsonFile(USAGE_FILE, {
      calls: 0,
      failures: 0,
      prompt_tokens: 0,
      completion_tokens: 0,
      by_model: {},
      updated_at: 0,
    });
    cur.calls += patch.ok ? 1 : 0;
    cur.failures += patch.ok ? 0 : 1;
    cur.prompt_tokens += patch.prompt_tokens || 0;
    cur.completion_tokens += patch.completion_tokens || 0;
    if (patch.model) {
      const m = cur.by_model[patch.model] || { calls: 0, prompt_tokens: 0, completion_tokens: 0 };
      if (patch.ok) m.calls += 1;
      m.prompt_tokens += patch.prompt_tokens || 0;
      m.completion_tokens += patch.completion_tokens || 0;
      cur.by_model[patch.model] = m;
    }
    cur.updated_at = Date.now();
    await writeJsonFile(USAGE_FILE, cur);
  } catch {
    /* 记账失败不影响主流程 */
  }
}

export async function readUsage() {
  return readJsonFile(USAGE_FILE, {
    calls: 0,
    failures: 0,
    prompt_tokens: 0,
    completion_tokens: 0,
    by_model: {},
    updated_at: 0,
  });
}

/**
 * 调一次 chat completions。
 * 返回 { content, usage, model, ms }。
 */
export async function chat(messages, { json = false, maxTokens = 4096, temperature = 0.2, retries = 2, timeoutMs } = {}) {
  if (!apiKey) throw new LlmError('没有可用的模型 key（设 BANDAO_API_KEY 或让 DSH 凭据可用）', 'NO_KEY');

  const url = `${llmConfig.baseURL}/chat/completions`;
  const body = {
    model: llmConfig.model,
    messages,
    temperature,
    max_tokens: maxTokens,
  };
  if (json) body.response_format = { type: 'json_object' };

  const budget = timeoutMs || llmConfig.timeoutMs;
  let lastErr;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const started = Date.now();
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), budget);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
        body: JSON.stringify(body),
        signal: ac.signal,
      });
      const text = await res.text();
      if (!res.ok) throw new LlmError(`模型返回 ${res.status}: ${text.slice(0, 200)}`, `HTTP_${res.status}`);
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new LlmError('模型返回非 JSON', 'BAD_BODY');
      }
      const content = data?.choices?.[0]?.message?.content ?? '';
      const usage = data?.usage || {};
      await recordUsage({
        ok: true,
        model: data?.model || llmConfig.model,
        prompt_tokens: usage.prompt_tokens || 0,
        completion_tokens: usage.completion_tokens || 0,
      });
      return { content, usage, model: data?.model || llmConfig.model, ms: Date.now() - started };
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
    } finally {
      clearTimeout(timer);
    }
  }

  await recordUsage({ ok: false, model: llmConfig.model });
  throw lastErr instanceof LlmError ? lastErr : new LlmError(lastErr?.message || '模型调用失败', 'NETWORK');
}

/** 直接要求模型产出 JSON 对象。 */
export async function chatJson(messages, opts = {}) {
  const out = await chat(messages, { ...opts, json: true });
  try {
    return { json: parseJsonLoose(out.content), raw: out };
  } catch {
    return { json: null, raw: out };
  }
}

/** JSON 失败自动重试一次（提醒模型"只输出 JSON"），用于结构化程度高的任务。 */
export async function chatJsonRetry(messages, { maxTokens = 4000, temperature = 0.3 } = {}) {
  const first = await chatJson(messages, { maxTokens, temperature });
  if (first.json) return first;
  const retry = await chatJson(
    [
      ...messages,
      {
        role: 'user',
        content:
          '上一次输出不是合法 JSON（可能被截断或夹了多余文字）。请只输出一个合法 JSON 对象，字段与上面完全一致，summary/narrative 控制在 500 字内，不要解释、不要代码块。',
      },
    ],
    { maxTokens, temperature: 0 }
  );
  return retry.json ? retry : first;
}

export async function ensureMineDirs() {
  await fs.mkdir(path.join(DATA_DIR, 'mine', 'videos'), { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'mine', 'reports'), { recursive: true });
  await fs.mkdir(path.join(DATA_DIR, 'logs'), { recursive: true });
}
