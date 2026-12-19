#!/usr/bin/env node
/**
 * One command to score the app on the practice cases with the real model:
 *   npm run check
 * Builds the app, starts it on port 3123, runs every practice case (paced for the
 * Gemini free tier), stops the app and writes eval-results/latest.txt.
 * To compare thinking budgets:  npm run check -- --thinking 1024
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";

const port = 3123;
const delay = process.env.EVAL_DELAY_MS || "7000";
const tIdx = process.argv.indexOf("--thinking");
const thinking = tIdx > 0 ? process.argv[tIdx + 1] : undefined;
const env = { ...process.env, ...(thinking ? { LLM_THINKING: thinking } : {}) };
if (thinking) console.log(`Thinking budget for this run: ${thinking}`);
const server = spawn("npx", ["next", "start", "-p", String(port)], { shell: true, stdio: "ignore", env });
const up = async () => {
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`http://localhost:${port}/api/context-war`);
      return true;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  return false;
};
if (!(await up())) {
  console.error("The app did not start.");
  server.kill();
  process.exit(1);
}
const r = spawnSync("node", ["scripts/eval.mjs", `http://localhost:${port}`, "--delay", delay], { encoding: "utf8", shell: true });
const out = (r.stdout || "") + (r.stderr || "");
fs.mkdirSync("eval-results", { recursive: true });
fs.writeFileSync("eval-results/latest.txt", (thinking ? `Thinking budget: ${thinking}\n` : "") + out);
console.log(out);
console.log("Saved eval-results/latest.txt");
if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(server.pid), "/T", "/F"]);
else server.kill();
process.exit(0);
