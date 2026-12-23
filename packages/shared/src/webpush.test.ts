import { describe, expect, it } from "vitest";
import { createPublicKey, verify } from "node:crypto";
import { encryptPush, isPushEndpoint, makePushKeys, pushAuthorization } from "./webpush";

describe("web push", () => {
  it("encrypts exactly like the worked example in RFC 8291", () => {
    const out = encryptPush("When I grow up, I want to be a watermelon", {
      p256dh: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4", auth: "BTBZMqHH6r4Tts7J_aSIgg"
    }, { salt: "DGv6ra1nlYgDCS1FRnbzlw", privateKey: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" });
    expect(out.toString("base64url")).toBe("DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN");
  });

  it("signs each request for the service it is going to", () => {
    const keys = makePushKeys(), pub = Buffer.from(keys.publicKey, "base64url");
    const [, jwt, k] = /^vapid t=(.+), k=(.+)$/.exec(pushAuthorization("https://fcm.googleapis.com/fcm/send/abc", keys, "https://example.org"))!;
    const [head, body, sig] = jwt!.split(".");
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(body!, "base64url").toString())).toMatchObject({ aud: "https://fcm.googleapis.com", sub: "https://example.org" });
    const key = createPublicKey({ format: "jwk", key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") } });
    expect(verify("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig!, "base64url"))).toBe(true);
  });

  it("only accepts addresses at real push services", () => {
    for (const ok of ["https://fcm.googleapis.com/fcm/send/x", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-sg2p.notify.windows.com/w/?token=x"]) expect(isPushEndpoint(ok)).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://evilfcm.googleapis.com.example.org/x", "https://notpush.apple.com/x", "https://fcm.googleapis.com:8443/x", "https://a@fcm.googleapis.com/x", "nonsense", ""]) expect(isPushEndpoint(bad)).toBe(false);
  });
});
