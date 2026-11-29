import assert from "node:assert/strict";
import { after, beforeEach, describe, test } from "node:test";
import { and, eq } from "drizzle-orm";
import { db, pool } from "@/db";
import { conversationMembers, conversations, messages, users } from "@/db/schema";
import {
  addGroupMembers,
  blockedAmong,
  blockUser,
  clearConversation,
  createDirectConversation,
  createGroupConversation,
  deleteMessageForEveryone,
  editMessage,
  getMessageAudience,
  GroupFullError,
  hideMessage,
  listConversations,
  listMessages,
  markRead,
  removeGroupMember,
  setMemberRole,
  settleConversationsAfterLeave,
} from "@/server/chat-service";
import { GROUP_MEMBER_MAX } from "@/lib/validation";
import { createUser, fakeEnvelope, resetDatabase, send } from "./helpers";

beforeEach(resetDatabase);
after(() => pool.end());

const ids = (rows: { userId: string }[]) => rows.map((r) => r.userId).sort();

async function roleOf(conversationId: string, userId: string) {
  const [row] = await db
    .select({ role: conversationMembers.role })
    .from(conversationMembers)
    .where(and(eq(conversationMembers.userId, userId), eq(conversationMembers.conversationId, conversationId)));
  return row?.role;
}

describe("message audience (getMessageAudience)", () => {
  test("excludes later joiners, members who hid the message and members who cleared the chat", async () => {
    const [a, b, c, d, e] = await Promise.all(["Alice", "Bob", "Carol", "Dave", "Erin"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Group", [b, c, e]);
    const { message: old } = await send(group.id, a);

    await addGroupMembers(group.id, [d]);
    await hideMessage(old.id, c);
    await clearConversation(group.id, e, false);
    const { message: fresh } = await send(group.id, a);

    assert.deepEqual(ids(await getMessageAudience(group.id, old.id)), [a, b].sort());
    assert.deepEqual(ids(await getMessageAudience(group.id, fresh.id)), [a, b, c, d, e].sort());
  });

  test("returns the current key id, null for a member without a key", async () => {
    const a = await createUser("Alice");
    const b = await createUser("Bob", { withKey: false });
    const direct = await createDirectConversation(a, b);
    const { message } = await send(direct!.id, a);

    const audience = await getMessageAudience(direct!.id, message.id);
    assert.equal(audience.find((m) => m.userId === b)?.keyId, null);
    assert.ok(audience.find((m) => m.userId === a)?.keyId);
  });
});

describe("operations inside transactions", () => {
  test("more concurrent edits and deletes than the pool size finish without deadlock", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = await createDirectConversation(a, b);
    const sent = [];
    for (let i = 0; i < 30; i++) sent.push((await send(direct!.id, a)).message);

    // The pool has 10 connections; if a transaction asked for a second one, these calls would wait on each other.
    const results = await Promise.all(
      sent.map((m, i) =>
        i % 2 === 0
          ? editMessage(m.id, a, fakeEnvelope([{ userId: a, keyId: "k" }]))
          : deleteMessageForEveryone(m.id, a),
      ),
    );
    assert.ok(results.every((r) => r.ok));
  });

  test("account deletion and group settling share a transaction: admin is handed over, empty chat deleted", async () => {
    const [a, b, c] = await Promise.all([createUser("Alice"), createUser("Bob"), createUser("Carol")]);
    const group = await createGroupConversation(a, "Group", [b, c]);
    const lonely = await createGroupConversation(a, "Solo", [b]);
    await removeGroupMember(lonely.id, b);

    const settled = await db.transaction(async (tx) => {
      await tx.delete(users).where(eq(users.id, a));
      return settleConversationsAfterLeave(tx, [group.id, lonely.id]);
    });

    assert.equal(await roleOf(group.id, b), "admin", "the oldest member becomes admin");
    assert.equal(settled.find((r) => r.conversationId === lonely.id)?.deleted, true);
    const left = await db.select().from(conversations).where(eq(conversations.id, lonely.id));
    assert.equal(left.length, 0);
  });
});

describe("saving messages", () => {
  test("resending with the same clientId does not create a duplicate", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = await createDirectConversation(a, b);
    const first = await send(direct!.id, a, "11111111-1111-4111-8111-111111111111");
    const again = await send(direct!.id, a, "11111111-1111-4111-8111-111111111111");

    assert.equal(first.created, true);
    assert.equal(again.created, false);
    assert.equal(again.message.id, first.message.id);
  });

  test("a deleted chat returns with a new message while older messages stay hidden", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    await send(direct.id, a);
    await clearConversation(direct.id, b, true);
    assert.equal((await listConversations(b)).length, 0);

    const { message } = await send(direct.id, a);
    const list = await listConversations(b);
    assert.equal(list.length, 1);
    assert.equal(list[0].unreadCount, 1);
    assert.deepEqual((await listMessages(direct.id, b)).messages.map((m) => m.id), [message.id]);
  });
});

describe("read receipts", () => {
  test("the cursor only moves forward and only to an existing message", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message: m1 } = await send(direct.id, a);
    const { message: m2 } = await send(direct.id, a);

    assert.equal(await markRead(direct.id, b, m2.id + 1000), m2.id);
    assert.equal(await markRead(direct.id, b, m1.id), m2.id, "does not move back");
  });
});

describe("groups", () => {
  test("a new member does not see messages from before they were added", async () => {
    const [a, b, c, d] = await Promise.all(["Alice", "Bob", "Carol", "Dave"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Group", [b, c]);
    await send(group.id, a);
    assert.deepEqual(await addGroupMembers(group.id, [d, b]), [d], "an existing member is not added again");
    const { message } = await send(group.id, a);

    assert.deepEqual((await listMessages(group.id, d)).messages.map((m) => m.id), [message.id]);
  });

  test("the member limit cannot be exceeded", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const group = await createGroupConversation(a, "Group", [b]);
    const many = await Promise.all(Array.from({ length: GROUP_MEMBER_MAX - 1 }, (_, i) => createUser(`u${i}`)));
    await assert.rejects(addGroupMembers(group.id, many), GroupFullError);
  });

  test("the last admin cannot be demoted; when they leave the oldest member becomes admin", async () => {
    const [a, b, c] = await Promise.all([createUser("Alice"), createUser("Bob"), createUser("Carol")]);
    const group = await createGroupConversation(a, "Group", [b, c]);

    assert.equal(await setMemberRole(group.id, a, "member"), "last_admin");
    const result = await removeGroupMember(group.id, a);
    assert.equal(result?.deleted, false);
    assert.equal(await roleOf(group.id, b), "admin");
  });

  test("the group is deleted when the last member leaves", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const group = await createGroupConversation(a, "Group", [b]);
    await removeGroupMember(group.id, b);
    const result = await removeGroupMember(group.id, a);
    assert.equal(result?.deleted, true);
  });
});

describe("edit and delete rules", () => {
  test("only the sender can edit, and only within the window", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message } = await send(direct.id, a);
    const envelope = fakeEnvelope([{ userId: a, keyId: "k" }]);

    assert.deepEqual(await editMessage(message.id, b, envelope), { ok: false, reason: "forbidden" });
    await db
      .update(messages)
      .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(messages.id, message.id));
    assert.deepEqual(await editMessage(message.id, a, envelope), { ok: false, reason: "expired" });
  });

  test("a non-member cannot find the message", async () => {
    const [a, b, outsider] = await Promise.all([createUser("Alice"), createUser("Bob"), createUser("Outsider")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message } = await send(direct.id, a);
    assert.deepEqual(await deleteMessageForEveryone(message.id, outsider), { ok: false, reason: "not_found" });
  });
});

describe("blocking", () => {
  test("a block is visible in both directions", async () => {
    const [a, b, c] = await Promise.all([createUser("Alice"), createUser("Bob"), createUser("Carol")]);
    await blockUser(b, a);
    assert.deepEqual([...(await blockedAmong(a, [b, c]))], [b]);
    assert.deepEqual([...(await blockedAmong(b, [a]))], [a]);
  });

  test("with a block no new direct chat is created, the existing one is returned", async () => {
    const [a, b] = await Promise.all([createUser("Alice"), createUser("Bob")]);
    assert.equal(await createDirectConversation(a, b, false), null);
    const created = await createDirectConversation(a, b);
    assert.equal((await createDirectConversation(a, b, false))?.id, created?.id);
  });
});
