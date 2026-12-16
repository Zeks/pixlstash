// Throwaway probe: what does the attached page actually show?
import { execSync } from "node:child_process";

const port = process.argv[2] || "9223";
const res = await fetch(`http://127.0.0.1:${port}/json/list`);
const targets = (await res.json()).filter(
  (t) => t.type === "page" && /^https?:\/\/(127\.0\.0\.1|localhost)/.test(t.url || "")
);
if (targets.length === 0) { console.log("no page target"); process.exit(1); }
const t = targets[0];
console.log("target:", t.title, t.url);

const ws = new WebSocket(t.webSocketDebuggerUrl);
let id = 0;
const pending = new Map();
const send = (method, params = {}) =>
  new Promise((resolve, reject) => {
    const i = ++id;
    pending.set(i, { resolve, reject });
    ws.send(JSON.stringify({ id: i, method, params }));
  });
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const p = pending.get(msg.id);
    pending.delete(msg.id);
    msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result);
  }
};
await new Promise((r) => (ws.onopen = r));

const evalJson = async (expression) => {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { __error: r.exceptionDetails.text || JSON.stringify(r.exceptionDetails) };
  return r.result.value;
};

console.log("--- page state ---");
console.log(await evalJson(`({
  href: location.href,
  title: document.title,
  cards: document.querySelectorAll(".thumbnail-card").length,
  scroller: (() => { const el = document.querySelector(".grid-scroll-wrapper");
    return el ? { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, children: el.children.length } : null; })(),
  bodyText: document.body.innerText.slice(0, 400),
})`));

console.log("--- count endpoint ---");
console.log(await evalJson(`fetch("/api/v1/pictures/count", { credentials: "same-origin" }).then(r => r.status).catch(e => String(e))`));
console.log(await evalJson(`fetch("/api/v1/pictures/count?stack_leaders_only=true", { credentials: "same-origin" }).then(r => r.json()).then(b => JSON.stringify(b)).catch(e => String(e))`));

console.log("--- perf metric names ---");
await send("Performance.enable");
const dumpMetrics = async (tag) => {
  const metrics = await send("Performance.getMetrics");
  const m = metrics.metrics || [];
  console.log(tag, m.map((x) => `${x.name}=${typeof x.value === "number" ? Math.round(x.value * 1000) / 1000 : x.value}`).join(" "));
};
await dumpMetrics("before-reload:");
await send("Page.reload", { ignoreCache: true });
await new Promise((r) => setTimeout(r, 4000));
await dumpMetrics("after-reload:");
await new Promise((r) => setTimeout(r, 3000));
await dumpMetrics("3s-later:");

ws.close();
