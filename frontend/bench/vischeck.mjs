// Probe: is the page visible (not minimized/occluded)? Throttling check.
const port = process.argv[2] || "9223";
const res = await fetch(`http://127.0.0.1:${port}/json/list`);
const targets = (await res.json()).filter(
  (t) => t.type === "page" && /^https?:\/\/(127\.0\.0\.1|localhost)/.test(t.url || "")
);
if (targets.length === 0) { console.log("no page target"); process.exit(1); }
const ws = new WebSocket(targets[0].webSocketDebuggerUrl);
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
  return r.exceptionDetails ? { __error: r.exceptionDetails.text } : r.result.value;
};
console.log(await evalJson(`({
  visibility: document.visibilityState,
  hasFocus: document.hasFocus(),
  scrollY: document.querySelector(".grid-scroll-wrapper")?.scrollTop ?? null,
  scrollHeight: document.querySelector(".grid-scroll-wrapper")?.scrollHeight ?? null,
})`));
ws.close();
