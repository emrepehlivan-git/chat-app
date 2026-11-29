import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, test } from "node:test";
import { hitLimit, resetLimit } from "@/lib/rate-limit";
import type { MessageEnvelope } from "@/lib/types";
import { envelopeSchema, sendMessageSchema } from "@/lib/validation";
import { resolveClientIp, stampClientIp } from "@/server/client-ip";
import { recipientsCurrent } from "@/server/recipients";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";

const envelope = (senderKeyId: string, recipients: [string, string][]): MessageEnvelope => ({
  v: 2,
  senderKeyId,
  ephemeralKey: "AAAA",
  iv: "AAAA",
  ciphertext: "AAAA",
  recipients: recipients.map(([userId, keyId]) => ({ userId, keyId, iv: "AAAA", wrappedKey: "AAAA" })),
  signature: "AAAA",
});

describe("recipientsCurrent", () => {
  const members = [
    { userId: A, keyId: "ka" },
    { userId: B, keyId: "kb" },
  ];

  test("tüm üyelere güncel anahtarla şifrelenmiş zarfı kabul eder", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"]]), members, A), true);
  });

  test("eksik, fazla veya tekrarlanan alıcıyı reddeder", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"], [C, "kc"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [A, "ka"]]), members, A), false);
  });

  test("eski anahtarı ve anahtarı olmayan üyeyi reddeder", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "eski"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("eski", [[A, "ka"], [B, "kb"]]), members, A), false);
    const keyless = [members[0], { userId: B, keyId: null }];
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"]]), keyless, A), false);
  });

  test("gönderen alıcılar arasında değilse reddeder", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[B, "kb"]]), [{ userId: B, keyId: "kb" }], A), false);
  });
});

describe("istemci IP'si", () => {
  const request = (forwarded?: string) =>
    ({ headers: forwarded ? { "x-forwarded-for": forwarded } : {}, socket: { remoteAddress: "10.0.0.1" } }) as unknown as IncomingMessage;
  const original = process.env.TRUST_PROXY;
  afterEach(() => {
    process.env.TRUST_PROXY = original;
  });

  test("vekil yoksa X-Forwarded-For yok sayılır", () => {
    process.env.TRUST_PROXY = "false";
    assert.equal(resolveClientIp(request("1.2.3.4")), "10.0.0.1");
  });

  test("vekil varsa istemcinin yazamayacağı en sağdaki değer kullanılır", () => {
    process.env.TRUST_PROXY = "true";
    assert.equal(resolveClientIp(request("6.6.6.6, 1.2.3.4")), "1.2.3.4");
  });

  test("istemcinin gönderdiği x-client-ip başlığı ezilir", () => {
    process.env.TRUST_PROXY = "false";
    const req = request();
    req.headers["x-client-ip"] = "9.9.9.9";
    stampClientIp(req);
    assert.equal(req.headers["x-client-ip"], "10.0.0.1");
  });
});

describe("hız sınırı", () => {
  test("sınır aşılınca true döner, pencere dolunca sıfırlanır", async () => {
    const key = `test:${Math.random()}`;
    assert.equal(hitLimit(key, 2, 50), false);
    assert.equal(hitLimit(key, 2, 50), false);
    assert.equal(hitLimit(key, 2, 50), true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(hitLimit(key, 2, 50), false);
    resetLimit(key);
  });
});

describe("doğrulama şemaları", () => {
  test("geçersiz base64 ve boş alıcı listesi reddedilir", () => {
    assert.equal(envelopeSchema.safeParse({ ...envelope("ka", [[A, "ka"]]), ciphertext: "<script>" }).success, false);
    assert.equal(envelopeSchema.safeParse(envelope("ka", [])).success, false);
  });

  test("ek sayısı sınırı uygulanır", () => {
    const attachmentIds = Array.from({ length: 11 }, () => crypto.randomUUID());
    const parsed = sendMessageSchema.safeParse({
      conversationId: A,
      clientId: B,
      envelope: envelope("ka", [[A, "ka"]]),
      attachmentIds,
    });
    assert.equal(parsed.success, false);
  });
});
