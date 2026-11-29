import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, afterEach, beforeEach, describe, test } from "node:test";
import { pool, db } from "@/db";
import { attachments } from "@/db/schema";
import { purgeStrayFiles } from "@/server/attachment-store";
import {
  addGroupMembers,
  blockUser,
  clearConversation,
  createDirectConversation,
  createGroupConversation,
  hideMessage,
  NotMemberError,
  readableAttachmentSize,
  removeGroupMember,
  saveMessage,
  setReaction,
  StaleRecipientsError,
} from "@/server/chat-service";
import { createUser, fakeEnvelope, resetDatabase, send, setKey } from "./helpers";

beforeEach(resetDatabase);
after(() => pool.end());

describe("saveMessage re-checks recipients inside its transaction", () => {
  test("accepts an envelope for exactly the current members and keys", async () => {
    const [a, b] = await Promise.all([createUser("Alice", { withKey: false }), createUser("Bob", { withKey: false })]);
    const [ka, kb] = await Promise.all([setKey(a, "ka"), setKey(b, "kb")]);
    const direct = (await createDirectConversation(a, b))!;
    const result = await saveMessage({
      conversationId: direct.id,
      senderId: a,
      clientId: randomUUID(),
      envelope: fakeEnvelope([{ userId: a, keyId: ka }, { userId: b, keyId: kb }], ka),
      attachmentIds: [],
    });
    assert.equal(result?.created, true);
  });

  test("a member added after the envelope was built makes it stale, with the new member list", async () => {
    const [a, b, c] = await Promise.all(["Alice", "Bob", "Carol"].map((n) => createUser(n, { withKey: false })));
    const [ka, kb, kc] = await Promise.all([setKey(a, "ka"), setKey(b, "kb"), setKey(c, "kc")]);
    const group = await createGroupConversation(a, "Group", [b, c]);
    const d = await createUser("Dave", { withKey: false });
    await setKey(d, "kd");
    // The sender encrypted for a, b and c; d joined before the message reached the transaction.
    const envelope = fakeEnvelope(
      [
        { userId: a, keyId: ka },
        { userId: b, keyId: kb },
        { userId: c, keyId: kc },
      ],
      ka,
    );
    await addGroupMembers(group.id, [d]);

    await assert.rejects(
      saveMessage({ conversationId: group.id, senderId: a, clientId: randomUUID(), envelope, attachmentIds: [] }),
      (error: unknown) => error instanceof StaleRecipientsError && error.memberIds.sort().join() === [a, b, c, d].sort().join(),
    );
  });

  test("a sender removed from the group cannot send", async () => {
    const [a, b, c] = await Promise.all(["Alice", "Bob", "Carol"].map((n) => createUser(n, { withKey: false })));
    const [ka, kb, kc] = await Promise.all([setKey(a, "ka"), setKey(b, "kb"), setKey(c, "kc")]);
    const group = await createGroupConversation(a, "Group", [b, c]);
    await removeGroupMember(group.id, c);
    await assert.rejects(
      saveMessage({
        conversationId: group.id,
        senderId: c,
        clientId: randomUUID(),
        envelope: fakeEnvelope([{ userId: a, keyId: ka }, { userId: b, keyId: kb }, { userId: c, keyId: kc }], kc),
        attachmentIds: [],
      }),
      NotMemberError,
    );
  });
});

describe("reactions and blocks", () => {
  test("a new reaction is refused in a blocked direct conversation; removing one still works", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message } = await send(direct.id, a);
    assert.equal((await setReaction(message.id, b, "👍")).ok, true);

    await blockUser(a, b);
    assert.deepEqual(await setReaction(message.id, b, "❤️"), { ok: false, reason: "blocked" });
    assert.deepEqual(await setReaction(message.id, a, "❤️"), { ok: false, reason: "blocked" }, "both directions");
    assert.equal((await setReaction(message.id, b, null)).ok, true);
  });

  test("a block does not stop reactions in a group", async () => {
    const [a, b, c] = await Promise.all(["Alice", "Bob", "Carol"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Group", [b, c]);
    const { message } = await send(group.id, a);
    await blockUser(a, b);
    assert.equal((await setReaction(message.id, b, "👍")).ok, true);
  });
});

describe("hideMessage", () => {
  test("refuses messages from before the user joined or cleared; hiding twice succeeds", async () => {
    const [a, b, c] = await Promise.all(["Alice", "Bob", "Carol"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Group", [b]);
    const { message: old } = await send(group.id, a);
    await addGroupMembers(group.id, [c]);
    assert.equal(await hideMessage(old.id, c), null, "later joiner");

    await clearConversation(group.id, b, false);
    assert.equal(await hideMessage(old.id, b), null, "after clearing");

    assert.equal(await hideMessage(old.id, a), group.id);
    assert.equal(await hideMessage(old.id, a), group.id, "idempotent");
  });
});

describe("readableAttachmentSize", () => {
  async function attach(conversationId: string, uploaderId: string, messageId: number | null) {
    const id = randomUUID();
    await db.insert(attachments).values({ id, conversationId, uploaderId, messageId, sizeBytes: 123 });
    return id;
  }

  test("an unsent upload is readable by its uploader only", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    const id = await attach(direct.id, a, null);
    assert.equal(await readableAttachmentSize(id, a), 123);
    assert.equal(await readableAttachmentSize(id, b), null);
  });

  test("a sent file follows its message's visibility", async () => {
    const [a, b, c, d] = await Promise.all(["Alice", "Bob", "Carol", "Dave"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Group", [b, c]);
    const { message } = await send(group.id, a);
    const id = await attach(group.id, a, message.id);
    await addGroupMembers(group.id, [d]);
    await clearConversation(group.id, c, false);

    assert.equal(await readableAttachmentSize(id, b), 123);
    assert.equal(await readableAttachmentSize(id, d), null, "joined after the message");
    assert.equal(await readableAttachmentSize(id, c), null, "cleared the chat");
    await hideMessage(message.id, b);
    assert.equal(await readableAttachmentSize(id, b), null, "deleted for me");
    const outsider = await createUser("Eve");
    assert.equal(await readableAttachmentSize(id, outsider), null);
  });
});

describe("purgeStrayFiles", () => {
  let dir: string;
  const original = process.env.UPLOAD_DIR;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "chat-uploads-"));
    process.env.UPLOAD_DIR = dir;
  });
  afterEach(async () => {
    process.env.UPLOAD_DIR = original;
    await rm(dir, { recursive: true, force: true });
  });

  async function file(name: string, ageMs: number) {
    const full = path.join(dir, name);
    await writeFile(full, "x");
    const when = new Date(Date.now() - ageMs);
    await utimes(full, when, when);
  }

  test("removes old files without a row and old partial uploads, keeps everything else", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    const known = randomUUID();
    await db.insert(attachments).values({ id: known, conversationId: direct.id, uploaderId: a, sizeBytes: 1 });
    const hour = 60 * 60 * 1000;
    const stray = randomUUID();
    const young = randomUUID();
    const oldPart = `${randomUUID()}.part`;
    const freshPart = `${randomUUID()}.part`;

    await file(known, 2 * hour);
    await file(stray, 2 * hour);
    await file(young, 60 * 1000);
    await file(oldPart, 25 * hour);
    await file(freshPart, 2 * hour);
    await file("README.txt", 48 * hour);

    assert.equal(await purgeStrayFiles(), 2);
    assert.deepEqual((await readdir(dir)).sort(), [known, young, freshPart, "README.txt"].sort());
  });

  test("a missing upload directory is not an error", async () => {
    await rm(dir, { recursive: true, force: true });
    assert.equal(await purgeStrayFiles(), 0);
  });
});
