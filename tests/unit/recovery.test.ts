import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createIdentity, decryptMessage, encryptMessage, openBackup, restoreIdentity } from "@/lib/e2e/crypto";
import {
  generateRecoveryCode,
  normalizeRecoveryCode,
  openRecoveryBackup,
  recoveryVerifier,
  sealPasswordBackup,
  sealRecoveryBackup,
} from "@/lib/e2e/recovery";

const USER = "00000000-0000-4000-8000-00000000000a";

async function setup() {
  const { identity, backup } = await createIdentity(USER, "first password");
  const jwk = (await openBackup(identity, backup, "first password"))!;
  return { identity, backup, jwk };
}

describe("recovery codes", () => {
  test("a code is 32 base32 characters in groups of four and normalizes to itself", () => {
    const code = generateRecoveryCode();
    assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(normalizeRecoveryCode(code), code.replace(/-/g, ""));
    assert.notEqual(generateRecoveryCode(), code);
  });

  test("typing variations are accepted, malformed input is not", () => {
    const code = generateRecoveryCode();
    const plain = code.replace(/-/g, "");
    assert.equal(normalizeRecoveryCode(` ${code.toLowerCase().replace(/-/g, " ")} `), plain);
    assert.equal(normalizeRecoveryCode("O".repeat(32)), "0".repeat(32));
    assert.equal(normalizeRecoveryCode("il".repeat(16)), "1".repeat(32));
    assert.equal(normalizeRecoveryCode(plain.slice(1)), null, "too short");
    assert.equal(normalizeRecoveryCode(`${plain.slice(1)}U`), null, "U is not in the alphabet");
  });

  test("the verifier is deterministic per code and does not reveal it", async () => {
    const code = generateRecoveryCode();
    const verifier = await recoveryVerifier(code);
    assert.equal(await recoveryVerifier(code.toLowerCase()), verifier);
    assert.notEqual(await recoveryVerifier(generateRecoveryCode()), verifier);
    assert.ok(!verifier.includes(code.replace(/-/g, "")));
  });

  test("the recovery backup reopens the same identity; a wrong code or another user's bundle does not", async () => {
    const { identity, jwk } = await setup();
    const code = generateRecoveryCode();
    const sealed = await sealRecoveryBackup(jwk, identity, code);

    const opened = await openRecoveryBackup(identity, sealed, code);
    assert.equal(opened?.identity.keyId, identity.keyId);
    assert.equal(await openRecoveryBackup(identity, sealed, generateRecoveryCode()), null);

    const other = await createIdentity("00000000-0000-4000-8000-00000000000b", "x");
    assert.equal(await openRecoveryBackup(other.identity, sealed, code), null, "bound to the user and key");
  });

  test("after a reset the new password opens the keys and old messages still decrypt", async () => {
    const { identity, jwk } = await setup();
    const context = { conversationId: "00000000-0000-4000-8000-0000000000c0", senderId: USER, clientId: "00000000-0000-4000-8000-0000000000c1" };
    const envelope = await encryptMessage("before the reset", context, identity, [identity]);

    const code = generateRecoveryCode();
    const sealed = await sealRecoveryBackup(jwk, identity, code);
    const opened = (await openRecoveryBackup(identity, sealed, code))!;
    const newBackup = await sealPasswordBackup(opened.jwk, identity, "brand new password");

    assert.equal(await restoreIdentity(identity, newBackup, "first password"), null);
    const restored = (await restoreIdentity(identity, newBackup, "brand new password"))!;
    assert.equal(await decryptMessage(envelope, context, restored, identity.signingKey), "before the reset");
  });
});
