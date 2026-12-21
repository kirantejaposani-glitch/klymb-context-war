/**
 * Provider-agnostic JSON chat call. One env var (GEMINI_API_KEY or LLM_API_KEY) is enough.
 * Gemini is the default provider; Groq / OpenRouter keys are recognised by prefix, and any
 * other OpenAI-compatible service needs LLM_BASE_URL. Everything else is optional.
 */

export interface LlmConfig {
  provider: "gemini" | "openai";
  apiKey: string;
  model: string;
  fallbackModel: string | null;
  baseUrl: string;
  thinking: number;
  timeoutMs: number;
}

export function getLlmConfig(): LlmConfig | null {
  if (process.env.DRY_RUN === "1") return null;
  const apiKey = (process.env.LLM_API_KEY || process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || "").trim();
  if (!apiKey) return null;
  let provider = (process.env.LLM_PROVIDER || "").toLowerCase() as LlmConfig["provider"] | "";
  let baseUrl = process.env.LLM_BASE_URL || "";
  if (!provider) {
    // Google keys do not always start with "AIza", so Gemini is the default unless the key or a base URL says otherwise.
    const onlyGemini = !!process.env.GEMINI_API_KEY && !process.env.LLM_API_KEY && !process.env.GROQ_API_KEY;
    if (onlyGemini || apiKey.startsWith("AIza")) provider = "gemini";
    else if (apiKey.startsWith("gsk_") || apiKey.startsWith("sk-or-") || apiKey.startsWith("sk-") || baseUrl) provider = "openai";
    else provider = "gemini";
  }
  if (provider === "openai" && !baseUrl) {
    if (apiKey.startsWith("gsk_")) baseUrl = "https://api.groq.com/openai/v1";
    else if (apiKey.startsWith("sk-or-")) baseUrl = "https://openrouter.ai/api/v1";
    else baseUrl = "https://api.openai.com/v1";
  }
  const defaults: Record<string, [string, string | null]> = {
    // "-latest" aliases follow Google's current Flash models; if they ever 404, chatJson asks the API which models exist.
    // Lite first: on the free tier the full Flash model often answers 503 "high demand", and lite answered correctly in tests.
    gemini: ["gemini-flash-lite-latest", "gemini-flash-latest"],
    groq: ["openai/gpt-oss-120b", "llama-3.3-70b-versatile"],
    openrouter: ["openai/gpt-oss-120b:free", null],
    openai: ["gpt-4.1-mini", null],
  };
  const key =
    provider === "gemini" ? "gemini" : baseUrl.includes("groq") ? "groq" : baseUrl.includes("openrouter") ? "openrouter" : "openai";
  const [dm, df] = defaults[key];
  return {
    provider: provider as LlmConfig["provider"],
    apiKey,
    model: process.env.LLM_MODEL || dm,
    fallbackModel: process.env.LLM_FALLBACK_MODEL === "none" ? null : process.env.LLM_FALLBACK_MODEL || df,
    baseUrl,
    thinking: Number(process.env.LLM_THINKING || 2048),
    timeoutMs: Number(process.env.LLM_TIMEOUT_MS || 20000),
  };
}

import { ATTR, setUsage, withSpan } from "./tracing";

// Overridable only for local tests against a fake server.
const GEMINI_BASE = (process.env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");

export class LlmError extends Error {
  constructor(message: string, public retryable: boolean) {
    super(message);
  }
}

async function postJson(url: string, headers: Record<string, string>, body: unknown, timeoutMs: number) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      const retryable = res.status === 429 || res.status === 404 || res.status >= 500;
      throw new LlmError(`HTTP ${res.status}: ${text.slice(0, 800)}`, retryable);
    }
    return JSON.parse(text);
  } catch (e) {
    if (e instanceof LlmError) throw e;
    const msg = (e as Error).name === "AbortError" ? `timeout after ${timeoutMs}ms` : (e as Error).message;
    throw new LlmError(msg, true);
  } finally {
    clearTimeout(t);
  }
}

async function callGemini(cfg: LlmConfig, model: string, system: string, user: string, schema: unknown, timeoutMs: number, thinking: number) {
  const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`;
  const generationConfig: Record<string, unknown> = {
    temperature: 0,
    responseMimeType: "application/json",
    responseSchema: schema,
  };
  // Only the 2.5 family accepts a thinking budget; "lite" models default to no thinking.
  if (/2\.5/.test(model)) generationConfig.thinkingConfig = { thinkingBudget: /lite/.test(model) ? Math.min(512, thinking) : thinking };
  const body = (gc: Record<string, unknown>) => ({
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts: [{ text: user }] }],
    generationConfig: gc,
  });
  let data;
  try {
    data = await postJson(url, { "x-goog-api-key": cfg.apiKey }, body(generationConfig), timeoutMs);
  } catch (e) {
    // If the API rejects the schema or thinking config (HTTP 400), retry once with plain JSON mode.
    if (!(e instanceof LlmError) || !/HTTP 400/.test(e.message) || /API key/i.test(e.message)) throw e;
    data = await postJson(url, { "x-goog-api-key": cfg.apiKey }, body({ temperature: 0, responseMimeType: "application/json" }), timeoutMs);
  }
  const u = data?.usageMetadata;
  setUsage(u?.promptTokenCount, u?.candidatesTokenCount, u?.totalTokenCount);
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  const text = parts
    .filter((p: { thought?: boolean }) => !p.thought)
    .map((p: { text?: string }) => p.text ?? "")
    .join("");
  if (!text) throw new LlmError(`empty response (${data?.candidates?.[0]?.finishReason ?? "no candidate"})`, true);
  return text;
}

async function callOpenAI(cfg: LlmConfig, model: string, system: string, user: string, timeoutMs: number) {
  const data = await postJson(
    `${cfg.baseUrl.replace(/\/$/, "")}/chat/completions`,
    { Authorization: `Bearer ${cfg.apiKey}` },
    {
      model,
      temperature: 0,
      response_format: { type: "json_object" },
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
    },
    timeoutMs
  );
  setUsage(data?.usage?.prompt_tokens, data?.usage?.completion_tokens, data?.usage?.total_tokens);
  const text = data?.choices?.[0]?.message?.content;
  if (!text) throw new LlmError("empty response", true);
  return text as string;
}

/** Pull the first JSON object out of a model reply (handles ```json fences and stray prose). */
export function extractJson(text: string): unknown {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(t.slice(start, end + 1));
    throw new Error("no JSON object in model reply");
  }
}

// Per-server memory: models that returned 404 are skipped, the last model that answered is tried first.
const deadModels = new Set<string>();
let workingModel: string | null = null;
let discovered: Promise<string[]> | null = null;

/** Ask the Gemini API which Flash models this key can use (newest first, full models before lite). */
export function discoverGeminiModels(cfg: LlmConfig): Promise<string[]> {
  if (!discovered) {
    discovered = (async () => {
      try {
        const res = await fetch(`${GEMINI_BASE}/models?pageSize=200`, {
          headers: { "x-goog-api-key": cfg.apiKey },
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return [];
        const data = (await res.json()) as { models?: { name: string; supportedGenerationMethods?: string[] }[] };
        const ver = (n: string) => Number((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1] || 0);
        return (data.models || [])
          .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
          .map((m) => m.name.replace(/^models\//, ""))
          .filter((n) => /flash/.test(n) && !/image|tts|audio|live|embed|vision|thinking-exp|8b/.test(n))
          .sort((a, b) => Number(/lite/.test(a)) - Number(/lite/.test(b)) || ver(b) - ver(a) || Number(/preview|exp/.test(a)) - Number(/preview|exp/.test(b)))
          .slice(0, 4);
      } catch {
        return [];
      }
    })();
  }
  return discovered;
}

/**
 * One logical call: tries the main model, and on a rate limit / timeout / server error
 * tries the fallback model once. Returns the parsed JSON and how many HTTP calls were made.
 */
export async function chatJson(
  cfg: LlmConfig,
  system: string,
  user: string,
  schema: unknown,
  deadline: number,
  thinking: number = cfg.thinking
): Promise<{ json: unknown; model: string; attempts: number; errors: string[] }> {
  const base = [cfg.model, ...(cfg.fallbackModel ? [cfg.fallbackModel] : [])];
  const models = [...new Set([...(workingModel ? [workingModel] : []), ...base])].filter((m) => !deadModels.has(m));
  const errors: string[] = [];
  let attempts = 0;
  let looked = false;
  let busyTries = 0;
  for (let i = 0; i < models.length && attempts < 6; i++) {
    const model = models[i];
    const left = deadline - Date.now();
    if (left < 4000) break;
    attempts++;
    try {
      const timeout = Math.min(cfg.timeoutMs, left - 1500);
      const text = await withSpan(
        cfg.provider === "gemini" ? "gemini.generate" : "llm.chat",
        "LLM",
        {
          [ATTR.model]: model,
          [ATTR.provider]: cfg.provider === "gemini" ? "google" : "openai",
          [ATTR.params]: JSON.stringify({ temperature: 0, thinking }),
          [ATTR.input]: `${system}\n\n${user}`,
          [ATTR.inputMime]: "text/plain",
          [ATTR.outputMime]: "application/json",
        },
        () =>
          cfg.provider === "gemini"
            ? callGemini(cfg, model, system, user, schema, timeout, thinking)
            : callOpenAI(cfg, model, system, user, timeout),
        (t) => t
      );
      const json = extractJson(text);
      workingModel = model;
      return { json, model, attempts, errors };
    } catch (e) {
      const msg = (e as Error).message;
      errors.push(`${model}: ${msg}`);
      if (/HTTP 404/.test(msg)) {
        // Model retired or unknown for this key: never try it again on this server, and ask Gemini which models exist.
        deadModels.add(model);
        if (workingModel === model) workingModel = null;
        if (cfg.provider === "gemini" && !looked && !process.env.LLM_MODEL_STRICT) {
          looked = true;
          for (const m of await discoverGeminiModels(cfg)) if (!models.includes(m) && !deadModels.has(m)) models.push(m);
        }
        continue;
      }
      // Busy (503) or rate-limited (429): wait and try the same model again, up to 2 times, while time allows.
      const busy = /HTTP (429|503)|overloaded|high demand|UNAVAILABLE|RESOURCE_EXHAUSTED/i.test(msg);
      // With another model still to try, move on at once: a busy model rarely recovers within seconds.
      if (busy && i + 1 < models.length) continue;
      if (busy && busyTries < 2) {
        const hinted = Number((msg.match(/retryDelay"?\s*:\s*"?(\d+(?:\.\d+)?)s/) || [])[1] || 0) * 1000;
        const wait = hinted || (busyTries === 0 ? 2000 : 5000);
        // A long "retry after" hint means this model's quota is used up: try the next model at once instead.
        const nextExists = i + 1 < models.length;
        if (!(hinted > 8000 && nextExists) && wait <= 15000 && deadline - Date.now() - wait > 12000) {
          busyTries++;
          await new Promise((r) => setTimeout(r, wait));
          i--; // same model again
          continue;
        }
      }
      if (e instanceof LlmError && !e.retryable) break;
    }
  }
  throw new LlmError(errors.join(" || ") || "no time left for an LLM call", false);
}
