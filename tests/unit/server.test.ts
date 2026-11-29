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

  test("accepts an envelope encrypted for every member with current keys", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"]]), members, A), true);
  });

  test("rejects missing, extra or duplicated recipients", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"], [C, "kc"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [A, "ka"]]), members, A), false);
  });

  test("rejects a stale key and a member without a key", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "stale"]]), members, A), false);
    assert.equal(recipientsCurrent(envelope("stale", [[A, "ka"], [B, "kb"]]), members, A), false);
    const keyless = [members[0], { userId: B, keyId: null }];
    assert.equal(recipientsCurrent(envelope("ka", [[A, "ka"], [B, "kb"]]), keyless, A), false);
  });

  test("rejects when the sender is not among the recipients", () => {
    assert.equal(recipientsCurrent(envelope("ka", [[B, "kb"]]), [{ userId: B, keyId: "kb" }], A), false);
  });
});

describe("client IP", () => {
  const request = (forwarded?: string) =>
    ({ headers: forwarded ? { "x-forwarded-for": forwarded } : {}, socket: { remoteAddress: "10.0.0.1" } }) as unknown as IncomingMessage;
  const original = process.env.TRUST_PROXY;
  afterEach(() => {
    process.env.TRUST_PROXY = original;
  });

  test("ignores X-Forwarded-For without a proxy", () => {
    process.env.TRUST_PROXY = "false";
    assert.equal(resolveClientIp(request("1.2.3.4")), "10.0.0.1");
  });

  test("behind a proxy uses the rightmost value, which the client cannot write", () => {
    process.env.TRUST_PROXY = "true";
    assert.equal(resolveClientIp(request("6.6.6.6, 1.2.3.4")), "1.2.3.4");
  });

  test("overwrites an x-client-ip header sent by the client", () => {
    process.env.TRUST_PROXY = "false";
    const req = request();
    req.headers["x-client-ip"] = "9.9.9.9";
    stampClientIp(req);
    assert.equal(req.headers["x-client-ip"], "10.0.0.1");
  });
});

describe("rate limit", () => {
  test("returns true over the limit and resets after the window", async () => {
    const key = `test:${Math.random()}`;
    assert.equal(await hitLimit(key, 2, 50), false);
    assert.equal(await hitLimit(key, 2, 50), false);
    assert.equal(await hitLimit(key, 2, 50), true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(await hitLimit(key, 2, 50), false);
    await resetLimit(key);
  });
});

describe("validation schemas", () => {
  test("rejects invalid base64 and an empty recipient list", () => {
    assert.equal(envelopeSchema.safeParse({ ...envelope("ka", [[A, "ka"]]), ciphertext: "<script>" }).success, false);
    assert.equal(envelopeSchema.safeParse(envelope("ka", [])).success, false);
  });

  test("enforces the attachment count limit", () => {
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
