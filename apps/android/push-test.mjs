// Sends a notification to the virtual phone the way Sparrow's server does. Run by open-test.sh.
//   node push-test.mjs key                 makes keys and prints the public one
//   node push-test.mjs ask <port>          asks the open app to turn them on, through its page, and prints the device
//   node push-test.mjs send '<device>'     sends to that device
import { readFileSync, writeFileSync } from "node:fs";
import { encryptPush, isPushEndpoint, makePushKeys, pushAuthorization } from "../../packages/shared/src/webpush.ts";

const [what, text] = process.argv.slice(2);
if (what === "key") { const keys = makePushKeys(); writeFileSync("/tmp/push-keys.json", JSON.stringify(keys)); console.log(keys.publicKey); }
else if (what === "ask") {
  const { publicKey } = JSON.parse(readFileSync("/tmp/push-keys.json", "utf8"));
  const pages = await (await fetch(`http://127.0.0.1:${text}/json`)).json();
  const page = pages.find((p) => p.url.startsWith("https://app.sparrowapp.au/"));
  if (!page) throw new Error(`Sparrow is not open: ${JSON.stringify(pages.map((p) => p.url))}`);
  const line = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((yes, no) => { line.onopen = yes; line.onerror = () => no(new Error("the page would not talk")); });
  const script = `new Promise((yes) => {
    if (!window.sparrowApp) return yes({ problem: "the page cannot see the app" });
    setTimeout(() => yes({ problem: "no answer" }), 40000);
    sparrowApp.onmessage = (e) => { const said = JSON.parse(e.data); if (said.id === 9001) yes(said); };
    sparrowApp.postMessage(JSON.stringify({ do: "push-on", id: 9001, key: ${JSON.stringify(publicKey)}, renew: "https://api.example.invalid/push/renew" }));
  })`;
  const answer = new Promise((yes) => { line.onmessage = (e) => yes(JSON.parse(e.data)); });
  line.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression: script, awaitPromise: true, returnByValue: true } }));
  const said = (await answer).result?.result?.value;
  line.close();
  if (!said?.value?.endpoint) throw new Error(`the app said: ${JSON.stringify(said)}`);
  console.log(JSON.stringify(said.value));
}
else {
  const to = JSON.parse(text), keys = JSON.parse(readFileSync("/tmp/push-keys.json", "utf8"));
  if (!isPushEndpoint(to.endpoint)) throw new Error("the server would refuse this address");
  const notice = { title: "Ada in #general", body: "Sent while Sparrow was closed", tag: "push-test", from: "Ada", place: "#general" };
  const res = await fetch(to.endpoint, { method: "POST", body: encryptPush(JSON.stringify(notice), to), headers: { "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high", authorization: pushAuthorization(to.endpoint, keys, "https://sparrowapp.au") } });
  console.log(`Google answered ${res.status} ${await res.text()}`);
  if (!res.ok) process.exit(1);
}
