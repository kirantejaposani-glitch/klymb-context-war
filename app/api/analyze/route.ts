import { analyze } from "@/lib/pipeline";
import { normalizeRequest } from "@/lib/normalize";
import { CORS, readBody } from "@/lib/http";
import { PROMPT_VERSION } from "@/lib/prompt";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Same pipeline as /api/context-war, but returns the full trace for the UI. */
export async function POST(req: Request) {
  const c = normalizeRequest(await readBody(req));
  const a = await analyze(c);
  return Response.json(
    { caseId: c.caseId, question: c.question, docs: c.docs.map((d) => ({ id: d.id, text: d.text })), promptVersion: PROMPT_VERSION, ...a },
    { headers: CORS }
  );
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS });
}
