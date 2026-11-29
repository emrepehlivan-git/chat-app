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

describe("mesajı görebilenler (getMessageAudience)", () => {
  test("sonradan katılan, mesajı gizleyen ve sohbeti temizleyen hariç tutulur", async () => {
    const [a, b, c, d, e] = await Promise.all(["Ali", "Banu", "Cem", "Deniz", "Ece"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Grup", [b, c, e]);
    const { message: old } = await send(group.id, a);

    await addGroupMembers(group.id, [d]);
    await hideMessage(old.id, c);
    await clearConversation(group.id, e, false);
    const { message: fresh } = await send(group.id, a);

    assert.deepEqual(ids(await getMessageAudience(group.id, old.id)), [a, b].sort());
    assert.deepEqual(ids(await getMessageAudience(group.id, fresh.id)), [a, b, c, d, e].sort());
  });

  test("güncel anahtar kimliğini döndürür, anahtarı olmayanda null", async () => {
    const a = await createUser("Ali");
    const b = await createUser("Banu", { withKey: false });
    const direct = await createDirectConversation(a, b);
    const { message } = await send(direct!.id, a);

    const audience = await getMessageAudience(direct!.id, message.id);
    assert.equal(audience.find((m) => m.userId === b)?.keyId, null);
    assert.ok(audience.find((m) => m.userId === a)?.keyId);
  });
});

describe("transaction içindeki işlemler", () => {
  test("havuz boyutundan fazla eşzamanlı düzenleme ve silme kilitlenmeden biter", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    const direct = await createDirectConversation(a, b);
    const sent = [];
    for (let i = 0; i < 30; i++) sent.push((await send(direct!.id, a)).message);

    // Havuz 10 bağlantılık; transaction içinden ikinci bağlantı istenseydi bu çağrılar birbirini beklerdi.
    const results = await Promise.all(
      sent.map((m, i) =>
        i % 2 === 0
          ? editMessage(m.id, a, fakeEnvelope([{ userId: a, keyId: "k" }]))
          : deleteMessageForEveryone(m.id, a),
      ),
    );
    assert.ok(results.every((r) => r.ok));
  });

  test("hesap silme ve grup toparlama aynı transaction'da: yönetici devredilir, boş sohbet silinir", async () => {
    const [a, b, c] = await Promise.all([createUser("Ali"), createUser("Banu"), createUser("Cem")]);
    const group = await createGroupConversation(a, "Grup", [b, c]);
    const lonely = await createGroupConversation(a, "Yalnız", [b]);
    await removeGroupMember(lonely.id, b);

    const settled = await db.transaction(async (tx) => {
      await tx.delete(users).where(eq(users.id, a));
      return settleConversationsAfterLeave(tx, [group.id, lonely.id]);
    });

    assert.equal(await roleOf(group.id, b), "admin", "en eski üye yönetici olur");
    assert.equal(settled.find((r) => r.conversationId === lonely.id)?.deleted, true);
    const left = await db.select().from(conversations).where(eq(conversations.id, lonely.id));
    assert.equal(left.length, 0);
  });
});

describe("mesaj kaydetme", () => {
  test("aynı clientId ile yeniden gönderim çift kayıt oluşturmaz", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    const direct = await createDirectConversation(a, b);
    const first = await send(direct!.id, a, "11111111-1111-4111-8111-111111111111");
    const again = await send(direct!.id, a, "11111111-1111-4111-8111-111111111111");

    assert.equal(first.created, true);
    assert.equal(again.created, false);
    assert.equal(again.message.id, first.message.id);
  });

  test("silinen sohbet yeni mesajla listeye döner, eski mesajlar gizli kalır", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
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

describe("okundu bilgisi", () => {
  test("imleç yalnızca ileri ve yalnızca var olan mesaja gider", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message: m1 } = await send(direct.id, a);
    const { message: m2 } = await send(direct.id, a);

    assert.equal(await markRead(direct.id, b, m2.id + 1000), m2.id);
    assert.equal(await markRead(direct.id, b, m1.id), m2.id, "geri gitmez");
  });
});

describe("gruplar", () => {
  test("yeni üye eklendiği andan önceki mesajları görmez", async () => {
    const [a, b, c, d] = await Promise.all(["Ali", "Banu", "Cem", "Deniz"].map((n) => createUser(n)));
    const group = await createGroupConversation(a, "Grup", [b, c]);
    await send(group.id, a);
    assert.deepEqual(await addGroupMembers(group.id, [d, b]), [d], "mevcut üye tekrar eklenmez");
    const { message } = await send(group.id, a);

    assert.deepEqual((await listMessages(group.id, d)).messages.map((m) => m.id), [message.id]);
  });

  test("üye sınırı aşılamaz", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    const group = await createGroupConversation(a, "Grup", [b]);
    const many = await Promise.all(Array.from({ length: GROUP_MEMBER_MAX - 1 }, (_, i) => createUser(`u${i}`)));
    await assert.rejects(addGroupMembers(group.id, many), GroupFullError);
  });

  test("son yöneticinin yetkisi alınamaz; son yönetici ayrılınca en eski üye yönetici olur", async () => {
    const [a, b, c] = await Promise.all([createUser("Ali"), createUser("Banu"), createUser("Cem")]);
    const group = await createGroupConversation(a, "Grup", [b, c]);

    assert.equal(await setMemberRole(group.id, a, "member"), "last_admin");
    const result = await removeGroupMember(group.id, a);
    assert.equal(result?.deleted, false);
    assert.equal(await roleOf(group.id, b), "admin");
  });

  test("son üye ayrılınca grup silinir", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    const group = await createGroupConversation(a, "Grup", [b]);
    await removeGroupMember(group.id, b);
    const result = await removeGroupMember(group.id, a);
    assert.equal(result?.deleted, true);
  });
});

describe("düzenleme ve silme kuralları", () => {
  test("yalnızca gönderen ve süre içinde düzenleyebilir", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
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

  test("üye olmayan mesajı bulamaz", async () => {
    const [a, b, outsider] = await Promise.all([createUser("Ali"), createUser("Banu"), createUser("Yabancı")]);
    const direct = (await createDirectConversation(a, b))!;
    const { message } = await send(direct.id, a);
    assert.deepEqual(await deleteMessageForEveryone(message.id, outsider), { ok: false, reason: "not_found" });
  });
});

describe("engelleme", () => {
  test("engel iki yönde de görünür", async () => {
    const [a, b, c] = await Promise.all([createUser("Ali"), createUser("Banu"), createUser("Cem")]);
    await blockUser(b, a);
    assert.deepEqual([...(await blockedAmong(a, [b, c]))], [b]);
    assert.deepEqual([...(await blockedAmong(b, [a]))], [a]);
  });

  test("engel varken yeni birebir sohbet açılmaz, mevcut olan döner", async () => {
    const [a, b] = await Promise.all([createUser("Ali"), createUser("Banu")]);
    assert.equal(await createDirectConversation(a, b, false), null);
    const created = await createDirectConversation(a, b);
    assert.equal((await createDirectConversation(a, b, false))?.id, created?.id);
  });
});
