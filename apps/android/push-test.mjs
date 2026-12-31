// Sends a notification to the virtual phone the way Sparrow's server does. Run by open-test.sh.
//   node push-test.mjs key                 makes keys and prints the public one
//   node push-test.mjs send '<device>'     sends to that device
import { readFileSync, writeFileSync } from "node:fs";
import { encryptPush, isPushEndpoint, makePushKeys, pushAuthorization } from "../../packages/shared/src/webpush.ts";

const [what, text] = process.argv.slice(2);
if (what === "key") { const keys = makePushKeys(); writeFileSync("/tmp/push-keys.json", JSON.stringify(keys)); console.log(keys.publicKey); }
else {
  const to = JSON.parse(text), keys = JSON.parse(readFileSync("/tmp/push-keys.json", "utf8"));
  if (!isPushEndpoint(to.endpoint)) throw new Error("the server would refuse this address");
  const notice = { title: "Ada in #general", body: "Sent while Sparrow was closed", tag: "push-test", from: "Ada", place: "#general" };
  const res = await fetch(to.endpoint, { method: "POST", body: encryptPush(JSON.stringify(notice), to), headers: { "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "high", authorization: pushAuthorization(to.endpoint, keys, "https://sparrowapp.au") } });
  console.log(`Google answered ${res.status} ${await res.text()}`);
  if (!res.ok) process.exit(1);
}
