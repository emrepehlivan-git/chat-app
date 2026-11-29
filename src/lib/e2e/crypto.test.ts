import assert from "node:assert/strict";
import { test } from "node:test";
import { CIPHERTEXT_MAX, SOCKET_MAX_BYTES } from "@/lib/validation";
import { decodeContent, encodeContent } from "./content";
import {
  createIdentity,
  decryptAttachment,
  decryptMessage,
  encryptAttachment,
  encryptMessage,
  isValidBundle,
  resealBackup,
  restoreIdentity,
  safetyNumber,
} from "./crypto";

const conversationId = "11111111-1111-4111-8111-111111111111";
const clientId = "22222222-2222-4222-8222-222222222222";
const ALICE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const EVE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const PASSWORD = "password12345";
const context = { conversationId, senderId: ALICE, clientId };

const setup = async () => ({
  alice: (await createIdentity(ALICE, PASSWORD)).identity,
  bob: (await createIdentity(BOB, PASSWORD)).identity,
  eve: (await createIdentity(EVE, PASSWORD)).identity,
});

test("sender and recipient decrypt the message; non-ASCII text and emoji survive", async () => {
  const { alice, bob } = await setup();
  const text = "naïve café — 日本語 🔐";
  const envelope = await encryptMessage(text, context, alice, [alice, bob]);
  assert.equal(await decryptMessage(envelope, context, bob, alice.signingKey), text);
  assert.equal(await decryptMessage(envelope, context, alice, alice.signingKey), text);
  assert.ok(!JSON.stringify(envelope).includes("café"));
});

test("a non-recipient cannot decrypt", async () => {
  const { alice, bob, eve } = await setup();
  const envelope = await encryptMessage("secret", context, alice, [alice, bob]);
  await assert.rejects(decryptMessage(envelope, context, eve, alice.signingKey));
});

test("copying a recipient entry onto yourself does not help either", async () => {
  const { alice, bob, eve } = await setup();
  const envelope = await encryptMessage("secret", context, alice, [alice, bob]);
  const entry = { ...envelope.recipients[1], userId: EVE, keyId: eve.keyId };
  const forged = { ...envelope, recipients: [...envelope.recipients, entry] };
  await assert.rejects(decryptMessage(forged, context, eve, alice.signingKey));
});

test("tampered ciphertext or recipient list is rejected", async () => {
  const { alice, bob } = await setup();
  const envelope = await encryptMessage("secret", context, alice, [alice, bob]);
  const bytes = Buffer.from(envelope.ciphertext, "base64");
  bytes[0] ^= 1;
  await assert.rejects(
    decryptMessage({ ...envelope, ciphertext: bytes.toString("base64") }, context, bob, alice.signingKey),
    /Invalid signature/,
  );
  await assert.rejects(
    decryptMessage({ ...envelope, recipients: envelope.recipients.slice(1) }, context, bob, alice.signingKey),
    /Invalid signature/,
  );
});

test("a message cannot be moved to another conversation, sender or clientId", async () => {
  const { alice, bob } = await setup();
  const envelope = await encryptMessage("secret", context, alice, [alice, bob]);
  for (const moved of [
    { ...context, conversationId: "33333333-3333-4333-8333-333333333333" },
    { ...context, senderId: BOB },
    { ...context, clientId: "44444444-4444-4444-8444-444444444444" },
  ]) {
    await assert.rejects(decryptMessage(envelope, moved, bob, alice.signingKey), /Invalid signature/);
  }
});

test("a forged message signed by someone else is rejected", async () => {
  const { alice, bob, eve } = await setup();
  // Eve knows the recipients' public keys and builds a valid envelope, but cannot sign as Alice.
  const forged = await encryptMessage("forged", context, eve, [alice, bob]);
  await assert.rejects(decryptMessage(forged, context, bob, alice.signingKey), /Invalid signature/);
});

test("the account password restores the identity, a wrong one does not", async () => {
  const { identity, backup } = await createIdentity(ALICE, PASSWORD);
  const restored = await restoreIdentity(identity, backup, PASSWORD);
  assert.ok(restored);
  const { identity: bob } = await createIdentity(BOB, PASSWORD);
  const envelope = await encryptMessage("hello", context, bob, [identity]);
  assert.equal(await decryptMessage(envelope, context, restored, bob.signingKey), "hello");

  assert.equal(await restoreIdentity(identity, backup, "wrong-password"), null);
  // The server cannot hand over another identity's backup while publishing its own key.
  const other = await createIdentity(ALICE, PASSWORD);
  assert.equal(await restoreIdentity(other.identity, backup, PASSWORD), null);
});

test("after a password change the backup opens only with the new password", async () => {
  const { identity, backup } = await createIdentity(ALICE, PASSWORD);
  assert.equal(await resealBackup(identity, backup, "wrong-password", "new-password1"), null);
  const resealed = await resealBackup(identity, backup, PASSWORD, "new-password1");
  assert.ok(resealed);
  assert.ok(await restoreIdentity(identity, resealed, "new-password1"));
  assert.equal(await restoreIdentity(identity, resealed, PASSWORD), null);
});

test("a legacy recovery-key backup does not open with the password", async () => {
  const { identity, backup } = await createIdentity(ALICE, PASSWORD);
  assert.equal(await restoreIdentity(identity, { ...backup, v: 1 }, PASSWORD), null);
});

test("private keys cannot be exported", async () => {
  const { identity, backup } = await createIdentity(ALICE, PASSWORD);
  assert.equal(identity.encryptionPrivate.extractable, false);
  assert.equal(identity.signingPrivate.extractable, false);
  const restored = await restoreIdentity(identity, backup, PASSWORD);
  assert.equal(restored?.encryptionPrivate.extractable, false);
  assert.equal(restored?.signingPrivate.extractable, false);
});

test("the key id catches a forged key", async () => {
  const { alice, bob } = await setup();
  assert.equal(await isValidBundle(alice), true);
  assert.equal(await isValidBundle({ ...alice, encryptionKey: bob.encryptionKey }), false);
  assert.equal(await isValidBundle({ ...alice, userId: BOB }), false);
  assert.equal(await isValidBundle({ ...alice, encryptionKey: "AAAA" }), false);
});

test("the safety number matches on both sides and changes with the key", async () => {
  const { alice, bob, eve } = await setup();
  const number = await safetyNumber(alice, bob);
  assert.match(number, /^(\d{5} ){11}\d{5}$/);
  assert.equal(number, await safetyNumber(bob, alice));
  assert.notEqual(number, await safetyNumber(alice, { userId: BOB, keyId: eve.keyId }));
});

test("the largest group and the longest message fit within the socket limit", async () => {
  const { alice } = await setup();
  const members = await Promise.all(
    Array.from({ length: 101 }, (_, i) =>
      createIdentity(`00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, "p").then((r) => r.identity),
    ),
  );
  const attachment = {
    id: conversationId,
    key: "A".repeat(44),
    iv: "A".repeat(16),
    name: "€".repeat(200),
    type: "x".repeat(100),
    size: 50 * 1024 * 1024,
    width: 100_000,
    height: 100_000,
  };
  const plaintext = encodeContent({
    text: "€".repeat(4000),
    forwarded: true,
    attachments: Array.from({ length: 10 }, () => attachment),
  });
  const envelope = await encryptMessage(plaintext, context, alice, members);
  const size = Buffer.byteLength(JSON.stringify(envelope));
  assert.ok(size < SOCKET_MAX_BYTES, `envelope is ${size} bytes`);
  assert.ok(envelope.ciphertext.length <= CIPHERTEXT_MAX);
  assert.ok(envelope.recipients[0].wrappedKey.length <= 100);
  assert.ok(envelope.signature.length <= 200);
});

test("legacy v1 messages still decrypt as plain text", async () => {
  const { alice, bob } = await setup();
  const envelope = await encryptMessage('{"text":"looks like json"}', context, alice, [alice, bob], 1);
  assert.equal(envelope.v, 1);
  const plaintext = await decryptMessage(envelope, context, bob, alice.signingKey);
  assert.deepEqual(decodeContent(envelope.v, plaintext), {
    text: '{"text":"looks like json"}',
    forwarded: false,
    attachments: [],
  });
});

test("the server cannot present a v2 message as v1", async () => {
  const { alice, bob } = await setup();
  const envelope = await encryptMessage("{}", context, alice, [alice, bob]);
  assert.equal(envelope.v, 2);
  await assert.rejects(decryptMessage({ ...envelope, v: 1 }, context, bob, alice.signingKey), /Invalid signature/);
});

test("content comes from the sender and is validated", () => {
  const valid = { text: "", forwarded: true, attachments: [] };
  assert.throws(() => decodeContent(2, JSON.stringify(valid)), "empty message");
  assert.throws(() => decodeContent(2, "plain text"));
  assert.throws(() =>
    decodeContent(2, JSON.stringify({ ...valid, attachments: [{ id: "../../etc/passwd", key: "x", iv: "x" }] })),
  );
  assert.deepEqual(decodeContent(2, JSON.stringify({ ...valid, text: "hi" })), { ...valid, text: "hi" });
});

test("an attachment is encrypted and opens only with its key and when untampered", async () => {
  const original = new TextEncoder().encode("secret file contents").buffer as ArrayBuffer;
  const { ciphertext, key, iv } = await encryptAttachment(original);
  assert.ok(!Buffer.from(ciphertext).toString("latin1").includes("secret"));
  assert.deepEqual(Buffer.from(await decryptAttachment(ciphertext, key, iv)), Buffer.from(original));

  const other = await encryptAttachment(original);
  assert.notEqual(other.key, key);
  await assert.rejects(decryptAttachment(ciphertext, other.key, iv));

  const tampered = new Uint8Array(ciphertext.slice(0));
  tampered[0] ^= 1;
  await assert.rejects(decryptAttachment(tampered.buffer, key, iv));
});
