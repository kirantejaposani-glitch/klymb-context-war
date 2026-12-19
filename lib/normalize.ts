import { Doc, NormalizedCase } from "./types";

/**
 * The public spec only says the request carries "a case ID, a question and the documents".
 * Exact key names are not published, so accept every common shape.
 */

const CASE_KEYS = ["case_id", "caseId", "caseID", "case", "id"];
const QUESTION_KEYS = ["question", "query", "prompt", "q", "ask"];
const DOCS_KEYS = ["documents", "docs", "records", "context", "packet", "items", "files", "data", "sources", "entries", "corpus", "snippets", "passages", "chunks", "texts", "evidence_pool", "knowledge", "materials", "attachments"];
const DOC_ID_KEYS = ["id", "doc_id", "docId", "document_id", "documentId", "ID", "Id", "key", "record_id", "recordId", "ref", "code", "uid", "identifier", "doc_no", "docNo", "doc", "name"];
// "name" counts as an id only when it looks like one ("D7", "doc-12"), never a person's or file's full name.
const ID_LIKE = /^[A-Za-z]{0,8}[-_ #]?\d{1,5}$/;
const DOC_TEXT_KEYS = ["text", "content", "body", "record", "value", "message", "description", "details", "contents"];

function pick(obj: Record<string, unknown>, keys: string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null) return obj[k];
  }
  return undefined;
}

function isObj(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function asText(v: unknown): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

const LEADING_ID = /^\s*\[?\s*([A-Za-z]{1,6}[-_ ]?\d{1,4})\s*\]?\s*[:.)\-–—|]\s*/;

function docFromObject(o: Record<string, unknown>, index: number): Doc | null {
  let rawId: string | number | undefined;
  for (const k of DOC_ID_KEYS) {
    const v = o[k];
    if (v === undefined || v === null || v === "" || isObj(v) || Array.isArray(v)) continue;
    if ((k === "name" || k === "doc") && !ID_LIKE.test(String(v).trim())) continue;
    rawId = v as string | number;
    break;
  }
  const mainText = asText(pick(o, DOC_TEXT_KEYS));
  // Every other scalar field is metadata the model may need (title, type, date, author, status...).
  const meta: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (DOC_ID_KEYS.includes(k) && v === rawId) continue;
    if (DOC_TEXT_KEYS.includes(k) && asText(v) === mainText) continue;
    if (v === undefined || v === null || v === "") continue;
    meta.push(`${k}: ${asText(v)}`);
  }
  let text = [meta.join(" | "), mainText].filter(Boolean).join("\n");
  if (rawId === undefined || rawId === null || rawId === "") {
    const m = mainText.match(LEADING_ID);
    rawId = m ? m[1] : `#${index + 1}`;
  }
  if (typeof rawId !== "string" && typeof rawId !== "number") rawId = asText(rawId);
  if (!text.trim()) text = "(empty document)";
  return { rawId, id: String(rawId), text };
}

function docFromString(s: string, index: number): Doc {
  const m = s.match(LEADING_ID);
  if (m) return { rawId: m[1], id: m[1], text: s.slice(m[0].length).trim() || s };
  return { rawId: `#${index + 1}`, id: `#${index + 1}`, text: s };
}

function parseDocs(raw: unknown): Doc[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) arr = raw;
  else if (isObj(raw)) {
    // Map form: { "D1": "text", "D2": {...} }
    const out: Doc[] = [];
    for (const [k, v] of Object.entries(raw)) {
      if (isObj(v)) {
        const d = docFromObject({ id: k, ...v }, out.length);
        if (d) out.push({ ...d, rawId: k, id: k });
      } else out.push({ rawId: k, id: k, text: asText(v) });
    }
    return out;
  } else if (typeof raw === "string") {
    // One big string: split on lines that start with an id.
    const lines = raw.split(/\n(?=\s*\[?[A-Za-z]{1,6}[-_ ]?\d{1,4}\]?\s*[:.)\-–—|])/);
    // Drop a header line ("Documents:") that comes before the first id'd chunk.
    arr = lines.length > 1 && !LEADING_ID.test(lines[0]) && lines.slice(1).every((l) => LEADING_ID.test(l)) ? lines.slice(1) : lines;
  }
  const docs: Doc[] = [];
  arr.forEach((item, i) => {
    if (isObj(item)) {
      const d = docFromObject(item, i);
      if (d) docs.push(d);
    } else if (typeof item === "string") docs.push(docFromString(item, i));
    else if (item !== null && item !== undefined) docs.push(docFromString(asText(item), i));
  });
  return docs;
}

export function normalizeRequest(body: unknown): NormalizedCase {
  let b: Record<string, unknown> = isObj(body) ? body : {};
  // Some graders wrap the payload: { input: {...} } or { case: {...} }
  for (const wrap of ["input", "payload", "case", "data", "request"]) {
    const inner = b[wrap];
    if (isObj(inner) && (pick(inner, QUESTION_KEYS) !== undefined || pick(inner, DOCS_KEYS) !== undefined)) {
      const outer = { ...b };
      delete outer[wrap];
      b = { ...outer, ...inner };
      break;
    }
  }
  let caseId = pick(b, CASE_KEYS);
  if (isObj(caseId) || Array.isArray(caseId)) caseId = undefined;
  const question = asText(pick(b, QUESTION_KEYS)).trim();
  let docsRaw = pick(b, DOCS_KEYS);
  // Unknown key for the document list: use the first non-empty array of documents or strings.
  if (docsRaw === undefined) {
    docsRaw = Object.values(b).find((v) => Array.isArray(v) && v.length > 0 && v.every((x) => isObj(x) || typeof x === "string"));
  }
  const docs = parseDocs(docsRaw);

  return {
    caseId: (caseId as string | number | undefined) ?? null,
    question,
    docs,
  };
}

/** Canonical form for matching ids the model may have reformatted: "DOC-04" -> "doc4". */
export function canonId(s: string | number): string {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .replace(/([a-z])0+(\d)/g, "$1$2");
}

/** Build a resolver that maps whatever the model wrote back to the exact input id. */
export function makeIdResolver(docs: Doc[]) {
  const exact = new Map<string, Doc>();
  const canon = new Map<string, Doc | null>();
  const digits = new Map<string, Doc | null>();
  for (const d of docs) {
    exact.set(d.id, d);
    const c = canonId(d.id);
    canon.set(c, canon.has(c) ? null : d);
    const num = d.id.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    if (num) digits.set(num, digits.has(num) ? null : d);
  }
  const prefixes = new Set(docs.map((d) => d.id.replace(/[^A-Za-z]/g, "").toLowerCase()));
  const samePrefix = prefixes.size === 1 && docs.every((d) => /\d/.test(d.id));
  return (x: unknown): Doc | null => {
    if (x === null || x === undefined) return null;
    const s = String(x).trim().replace(/^\[|\]$/g, "");
    if (exact.has(s)) return exact.get(s)!;
    const c = canon.get(canonId(s));
    if (c) return c;
    // "4" or "DOC-04" for "D4": match on the number when every input id shares one prefix.
    const num = s.replace(/\D/g, "").replace(/^0+(?=\d)/, "");
    // Only for id-shaped text with an id-like word in front, so "CGPA 7" or "2.5" are never read as D7 / D25.
    const word = s.replace(/[^A-Za-z]/g, "").toLowerCase();
    const idWord = word === "" || prefixes.has(word) || ["doc", "document", "d", "id", "rec", "record", "ref", "item"].includes(word);
    if (num && (/^\d+$/.test(s) || (samePrefix && ID_LIKE.test(s) && idWord))) {
      const d = digits.get(num);
      if (d) return d;
    }
    return null;
  };
}
