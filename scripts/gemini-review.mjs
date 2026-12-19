#!/usr/bin/env node
/**
 * Second-model review with Gemini, used only at the 4 milestones listed in PROMPTS.md.
 *   node scripts/gemini-review.mjs reviews/milestone-1.md
 * Reads GEMINI_API_KEY from .env.local (never printed). Writes the answer next to the bundle:
 *   reviews/milestone-1.gemini.md
 */
import fs from "node:fs";
import path from "node:path";

const bundle = process.argv[2];
if (!bundle || !fs.existsSync(bundle)) {
  console.error("Usage: node scripts/gemini-review.mjs reviews/milestone-1.md");
  process.exit(1);
}

function readKey() {
  if (process.env.GEMINI_API_KEY) return process.env.GEMINI_API_KEY.trim();
  const envFile = path.join(process.cwd(), ".env.local");
  if (!fs.existsSync(envFile)) return "";
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const m = line.match(/^\s*(GEMINI_API_KEY|LLM_API_KEY)\s*=\s*"?([^"\s]+)"?/);
    if (m && m[2]) return m[2];
  }
  return "";
}

const key = readKey();
if (!key) {
  console.error("No GEMINI_API_KEY found. Add a line GEMINI_API_KEY=... to .env.local in this folder.");
  process.exit(1);
}

const text = fs.readFileSync(bundle, "utf8");
const system =
  "You are a senior reviewer for a hackathon entry. Be concrete: name the file and line or prompt sentence, say what breaks, and give the fix. " +
  "Prioritise issues that would lose points on hidden test cases (wrong decision, over-citing, under-citing, invalid ids, timeouts). Keep it under 600 words.";

const models = process.env.REVIEW_MODEL ? [process.env.REVIEW_MODEL] : ["gemini-pro-latest", "gemini-flash-latest", "gemini-flash-lite-latest"];
let data, model;
for (model of models) {
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text }] }],
      generationConfig: { temperature: 0.2 },
    }),
  });
  data = await res.json();
  if (res.ok) break;
  console.error(`${model} answered ${res.status}: ${JSON.stringify(data).slice(0, 300)}`);
  if (model === models[models.length - 1]) process.exit(1);
}
const answer = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
const out = bundle.replace(/\.md$/, "") + ".gemini.md";
fs.writeFileSync(out, `# Gemini review (${model}) of ${path.basename(bundle)}\n\n${answer}\n`);
console.log(`Saved ${out}`);
