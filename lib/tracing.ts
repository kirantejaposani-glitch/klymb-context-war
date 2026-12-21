/**
 * Future AGI tracing (traceAI). Off unless FI_API_KEY and FI_SECRET_KEY are both set,
 * so the app behaves exactly the same without them.
 *
 * Spans sent to Future AGI Observe:
 *   context-war.case  (CHAIN)  one per API request: question in, { decision, evidence } out
 *   gemini.generate   (LLM)    one per model HTTP call: model, prompt, reply, token counts
 */
import { trace, SpanStatusCode, type Span, type Tracer } from "@opentelemetry/api";

type Provider = { getTracer(name: string): Tracer; forceFlush(): Promise<void> };

let provider: Provider | null = null;
let tracer: Tracer | null = null;
let started = false;

export function tracingEnabled() {
  return !!(process.env.FI_API_KEY && process.env.FI_SECRET_KEY);
}

async function getTracer(): Promise<Tracer | null> {
  if (!tracingEnabled()) return null;
  if (!started) {
    started = true;
    try {
      const { register, ProjectType } = await import("@traceai/fi-core");
      provider = register({
        projectName: process.env.FI_PROJECT_NAME || "context-war",
        projectType: ProjectType.OBSERVE,
      }) as unknown as Provider;
      tracer = provider.getTracer("context-war");
    } catch (e) {
      console.error(`Future AGI tracing could not start: ${(e as Error).message}`);
      provider = null;
      tracer = null;
    }
  }
  return tracer;
}

// fi.* attribute names from @traceai/fi-semantic-conventions, written out so this file has no runtime dependency when tracing is off.
export const ATTR = {
  kind: "fi.span.kind",
  input: "input.value",
  inputMime: "input.mime_type",
  output: "output.value",
  outputMime: "output.mime_type",
  model: "gen_ai.request.model",
  provider: "gen_ai.provider.name",
  params: "gen_ai.request.parameters",
  promptTokens: "gen_ai.usage.input_tokens",
  completionTokens: "gen_ai.usage.output_tokens",
  totalTokens: "gen_ai.usage.total_tokens",
} as const;

/** Run fn inside a span when tracing is on; otherwise just run fn. */
export async function withSpan<T>(
  name: string,
  kind: "CHAIN" | "LLM",
  attrs: Record<string, string | number>,
  fn: (span: Span | null) => Promise<T>,
  output?: (r: T) => string
): Promise<T> {
  const t = await getTracer();
  if (!t) return fn(null);
  return t.startActiveSpan(name, async (span) => {
    span.setAttributes({ [ATTR.kind]: kind, ...attrs });
    try {
      const r = await fn(span);
      if (output) span.setAttribute(ATTR.output, output(r));
      span.setStatus({ code: SpanStatusCode.OK });
      return r;
    } catch (e) {
      span.recordException(e as Error);
      span.setStatus({ code: SpanStatusCode.ERROR, message: (e as Error).message.slice(0, 300) });
      throw e;
    } finally {
      span.end();
    }
  });
}

/** Record token counts on the current LLM span (no-op when tracing is off). */
export function setUsage(prompt?: number, completion?: number, total?: number) {
  const span = trace.getActiveSpan();
  if (!span) return;
  if (prompt != null) span.setAttribute(ATTR.promptTokens, prompt);
  if (completion != null) span.setAttribute(ATTR.completionTokens, completion);
  if (total != null) span.setAttribute(ATTR.totalTokens, total);
}

/** Send queued spans before a serverless function returns. */
export async function flushTraces() {
  if (!provider) return;
  try {
    await provider.forceFlush();
  } catch {
    /* tracing must never break a request */
  }
}
