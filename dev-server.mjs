// Local dev server: serves the static app and /api/chat.
// With ANTHROPIC_API_KEY set it runs the same handler as Vercel (api/chat.js).
// Without a key it falls back to the local Claude Code CLI (`claude -p`), so you can test before deploying.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { SYSTEM_PROMPT, buildMessages, cleanResult } from "./api/_prompt.js";

const ROOT = fileURLToPath(new URL(".", import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json; charset=utf-8", ".task": "application/octet-stream", ".svg": "image/svg+xml" };
const useApi = !!process.env.ANTHROPIC_API_KEY;
const apiHandler = useApi ? (await import("./api/chat.js")).POST : null;

function viaCli(body) {
  const msgs = buildMessages(body);
  const transcript = msgs.map((m) => (m.role === "user" ? `사용자: ${m.content}` : `너: ${m.content}`)).join("\n");
  const prompt = `${SYSTEM_PROMPT}\n\n지금까지의 대화:\n${transcript}\n\n마지막 사용자 메시지에 답해. 다른 말 없이 JSON 한 개만 출력: {"understood": "...", "reply": "...", "signs": ["key", ...]}`;
  return new Promise((resolve, reject) => {
    const child = spawn("claude", ["-p", "--output-format", "text"], { shell: true, windowsHide: true });
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", () => {
      const m = out.match(/\{[\s\S]*\}/);
      if (!m) return reject(new Error(err || "CLI 응답에서 JSON을 찾지 못했어요."));
      try { resolve(cleanResult(JSON.parse(m[0]))); } catch (e) { reject(e); }
    });
    child.stdin.end(prompt);
  });
}

createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/chat" && req.method === "POST") {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString("utf8");
    try {
      if (apiHandler) {
        const r = await apiHandler(new Request(url, { method: "POST", body: raw, headers: { "content-type": "application/json" } }));
        res.writeHead(r.status, { "content-type": "application/json; charset=utf-8" });
        return res.end(await r.text());
      }
      const result = await viaCli(JSON.parse(raw));
      res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify(result));
    } catch (e) {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ error: `답변을 받지 못했어요: ${e.message}` }));
    }
  }
  let path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, "");
  if (!path || path.endsWith("/") || path.endsWith("\\")) path += "index.html";
  if (path.startsWith("..") || path.startsWith("node_modules") || path.startsWith("api")) { res.writeHead(404); return res.end(); }
  try {
    const data = await readFile(join(ROOT, path));
    res.writeHead(200, { "content-type": TYPES[extname(path)] || "application/octet-stream" });
    res.end(data);
  } catch {
    res.writeHead(404); res.end("Not found");
  }
}).listen(PORT, () => {
  console.log(`손말 dev server: http://localhost:${PORT}  (AI: ${useApi ? "Claude API" : "Claude Code CLI"})`);
});
