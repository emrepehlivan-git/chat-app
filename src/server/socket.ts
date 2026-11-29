import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { auth, toPublicUser } from "@/lib/better-auth";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import type { MessageEnvelope, PublicUser, SendAck } from "@/lib/types";
import {
  clearConversationSchema,
  deleteMessageSchema,
  editMessageSchema,
  reactSchema,
  readSchema,
  sendMessageSchema,
  SOCKET_MAX_BYTES,
  typingSchema,
} from "@/lib/validation";
import { removeAttachmentFiles } from "./attachment-store";
import {
  AttachmentLinkError,
  blockedAmong,
  clearConversation,
  deleteMessageForEveryone,
  editMessage,
  getConversationInfo,
  getMemberIds,
  getMemberKeys,
  getMessageAudience,
  getMessageMeta,
  hideMessage,
  isMember,
  markRead,
  saveMessage,
  setReaction,
} from "./chat-service";
import { resolveClientIp } from "./client-ip";
import { type ChatServer, sessionRoom, setIO, userRoom } from "./io";
import { connect, disconnect, presenceAudience, presenceSnapshot } from "./presence";
import { notifyOffline } from "./push";

const log = logger.child("socket");

function isSameOrigin(origin: string | undefined, host: string | undefined, forwardedHost: unknown) {
  // Tarayıcı dışı istemciler Origin göndermez; onları da oturum çerezi doğrular.
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    return originHost === host || originHost === forwardedHost;
  } catch {
    return false;
  }
}

type MemberKey = { userId: string; keyId: string | null };

/**
 * Her üye güncel anahtarıyla alıcı olmalı; yoksa biri mesajı okuyamaz. Güvenlik için değil
 * (o istemcidedir), bozuk zarfın geri dönüşü olmadan kaydedilmemesi için.
 */
function recipientsCurrent(envelope: MessageEnvelope, members: MemberKey[], senderId: string) {
  const currentKeys = new Map(members.map((m) => [m.userId, m.keyId]));
  return (
    envelope.senderKeyId === currentKeys.get(senderId) &&
    envelope.recipients.length === members.length &&
    new Set(envelope.recipients.map((r) => r.userId)).size === members.length &&
    envelope.recipients.every((r) => currentKeys.get(r.userId) === r.keyId)
  );
}

/** Birebir sohbette mesajlaşmayı engelleyen durumlar. Gruplarda engel yalnızca eklemeyi durdurur. */
async function directSendBlocker(conversationId: string, senderId: string, memberIds: string[]) {
  const info = await getConversationInfo(conversationId);
  if (info?.type !== "direct") return null;
  const others = memberIds.filter((id) => id !== senderId);
  if (others.length === 0) return "Bu hesap silinmiş. Mesaj gönderilemez.";
  if ((await blockedAmong(senderId, others)).size > 0) return "Bu kişiyle mesajlaşamazsınız.";
  return null;
}

async function pushNewMessage(conversationId: string, sender: PublicUser, memberIds: string[]) {
  const info = await getConversationInfo(conversationId);
  if (!info) return;
  const recipients = memberIds.filter((id) => id !== sender.id);
  await notifyOffline(
    recipients,
    info.type === "group"
      ? { title: info.name ?? "Grup", body: `${sender.displayName}: Yeni mesaj`, conversationId }
      : { title: sender.displayName, body: "Yeni mesaj", conversationId },
  );
}

export function createSocketServer(httpServer: HttpServer): ChatServer {
  const io: ChatServer = new Server(httpServer, {
    path: "/socket.io",
    serveClient: false,
    maxHttpBufferSize: SOCKET_MAX_BYTES,
    // Next'in geliştirme HMR bağlantısı da aynı sunucudan geçer; ona dokunulmasın.
    destroyUpgrade: false,
    allowRequest: (req, callback) => {
      callback(null, isSameOrigin(req.headers.origin, req.headers.host, req.headers["x-forwarded-host"]));
    },
  });

  io.use(async (socket, next) => {
    const ip = resolveClientIp(socket.request);
    if (hitLimit(`socket-connect:${ip}`, 60, 60_000)) return next(new Error("rate_limited"));
    try {
      // Socket yanıtı çerez yazamaz; süre uzatmayı REST isteklerine bırak ki çerez ile kayıt ayrışmasın.
      const session = await auth.api.getSession({
        headers: new Headers({ cookie: socket.handshake.headers.cookie ?? "" }),
        query: { disableRefresh: true },
      });
      if (!session) return next(new Error("unauthorized"));
      socket.data.user = toPublicUser(session.user);
      socket.data.sessionId = session.session.id;
      next();
    } catch (error) {
      log.error("Socket kimlik doğrulaması başarısız", { err: error, ip });
      next(new Error("server_error"));
    }
  });

  const announcePresence = async (userId: string, online: boolean) => {
    const audience = await presenceAudience(userId);
    if (audience.length > 0) io.to(audience.map(userRoom)).emit("presence:update", { userId, online });
  };

  io.on("connection", (socket) => {
    const user: PublicUser = socket.data.user;
    socket.join([userRoom(user.id), sessionRoom(socket.data.sessionId)]);

    const sendSnapshot = () =>
      presenceSnapshot(user.id)
        .then((ids) => socket.emit("presence:snapshot", ids))
        .catch((error) => log.error("Çevrimiçi listesi gönderilemedi", { err: error, userId: user.id }));

    const cameOnline = connect(user.id);
    void sendSnapshot();
    if (cameOnline) {
      announcePresence(user.id, true).catch((error) => log.error("Çevrimiçi bilgisi yayılamadı", { err: error }));
    }

    socket.on("disconnect", () => {
      if (disconnect(user.id)) {
        announcePresence(user.id, false).catch((error) => log.error("Çevrimdışı bilgisi yayılamadı", { err: error }));
      }
    });

    socket.on("presence:sync", () => {
      if (hitLimit(`presence-sync:${socket.id}`, 10, 10_000)) return;
      void sendSnapshot();
    });

    // Veritabanı sorguları yarışırsa kimlikler gönderim sırasını izlemez ve mesajlar karışır;
    // bu yüzden bir bağlantının mesajları tek tek işlenir.
    let sendQueue: Promise<void> = Promise.resolve();
    socket.on("message:send", (payload, ack) => {
      if (typeof ack !== "function") return;
      sendQueue = sendQueue.then(() => handleSend(payload, ack));
    });

    const handleSend = async (payload: unknown, ack: (result: SendAck) => void) => {
      try {
        const parsed = sendMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "Mesaj geçersiz." });
        if (hitLimit(`send:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: "Çok hızlı gönderiyorsunuz. Biraz bekleyin." });
        }

        const { conversationId, clientId, envelope, attachmentIds } = parsed.data;
        const members = await getMemberKeys(conversationId);
        const memberIds = members.map((m) => m.userId);
        if (!memberIds.includes(user.id)) return ack({ ok: false, error: "Bu sohbete erişiminiz yok." });

        const blocker = await directSendBlocker(conversationId, user.id, memberIds);
        if (blocker) return ack({ ok: false, code: "blocked", error: blocker });

        if (!recipientsCurrent(envelope, members, user.id)) {
          return ack({ ok: false, code: "stale_keys", error: "Sohbetteki şifreleme anahtarları değişti.", memberIds });
        }

        const result = await saveMessage({ conversationId, clientId, envelope, attachmentIds, senderId: user.id });
        if (!result) return ack({ ok: false, error: "Mesaj kaydedilemedi." });

        ack({ ok: true, message: result.message });
        if (result.created) {
          io.to(memberIds.map(userRoom)).emit("message:new", result.message);
          pushNewMessage(conversationId, user, memberIds).catch((error) =>
            log.error("Bildirim hazırlanamadı", { err: error, conversationId }),
          );
        }
      } catch (error) {
        if (error instanceof AttachmentLinkError) {
          return ack({ ok: false, error: "Ek dosyalar bulunamadı. Tekrar deneyin." });
        }
        log.error("Mesaj gönderilemedi", { err: error, userId: user.id });
        ack({ ok: false, error: "Mesaj gönderilemedi." });
      }
    };

    socket.on("message:edit", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = editMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "İstek geçersiz." });
        if (hitLimit(`edit:${user.id}`, 20, 10_000)) {
          return ack({ ok: false, error: "Çok hızlı işlem yapıyorsunuz. Biraz bekleyin." });
        }
        const { messageId, envelope } = parsed.data;

        // Önce erişim denetlenir, sonra anahtarlar; başkasının sohbeti hakkında ipucu verilmesin.
        const meta = await getMessageMeta(messageId);
        if (!meta || !(await isMember(meta.conversationId, user.id))) {
          return ack({ ok: false, error: "Mesaj bulunamadı." });
        }
        const blocker = await directSendBlocker(meta.conversationId, user.id, await getMemberIds(meta.conversationId));
        if (blocker) return ack({ ok: false, code: "blocked", error: blocker });
        // Düzenleme yalnızca mesajı görebilenlere şifrelenir; sonradan katılan üye eski mesajı okuyamasın.
        const audience = await getMessageAudience(meta.conversationId, messageId);
        const audienceIds = audience.map((m) => m.userId);
        if (!audienceIds.includes(user.id)) return ack({ ok: false, error: "Mesaj bulunamadı." });
        if (!recipientsCurrent(envelope, audience, user.id)) {
          return ack({
            ok: false,
            code: "stale_keys",
            error: "Sohbetteki şifreleme anahtarları değişti.",
            memberIds: audienceIds,
          });
        }

        const result = await editMessage(messageId, user.id, envelope);
        if (!result.ok) {
          const errors = {
            not_found: "Mesaj bulunamadı.",
            forbidden: "Yalnızca kendi mesajlarınızı düzenleyebilirsiniz.",
            expired: "Bu mesajı düzenleme süresi doldu.",
            deleted: "Bu mesaj düzenlenemez.",
          };
          return ack({ ok: false, error: errors[result.reason] });
        }
        ack({ ok: true, message: result.message });
        io.to(audienceIds.map(userRoom)).emit("message:edited", result.message);
      } catch (error) {
        log.error("Mesaj düzenlenemedi", { err: error, userId: user.id });
        ack({ ok: false, error: "Mesaj düzenlenemedi." });
      }
    });

    socket.on("message:react", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = reactSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "İstek geçersiz." });
        if (hitLimit(`react:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: "Çok hızlı işlem yapıyorsunuz. Biraz bekleyin." });
        }
        const { messageId, emoji } = parsed.data;
        const conversationId = await setReaction(messageId, user.id, emoji);
        if (!conversationId) return ack({ ok: false, error: "Mesaj bulunamadı." });
        ack({ ok: true });
        const audience = await getMessageAudience(conversationId, messageId);
        io.to(audience.map((m) => userRoom(m.userId))).emit("message:reaction", { conversationId, messageId, userId: user.id, emoji });
      } catch (error) {
        log.error("Tepki kaydedilemedi", { err: error, userId: user.id });
        ack({ ok: false, error: "Tepki kaydedilemedi." });
      }
    });

    socket.on("message:delete", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = deleteMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "İstek geçersiz." });
        if (hitLimit(`delete:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: "Çok hızlı siliyorsunuz. Biraz bekleyin." });
        }
        const { messageId, scope } = parsed.data;

        if (scope === "me") {
          const conversationId = await hideMessage(messageId, user.id);
          if (!conversationId) return ack({ ok: false, error: "Mesaj bulunamadı." });
          ack({ ok: true });
          io.to(userRoom(user.id)).emit("message:hidden", { conversationId, messageId });
          return;
        }

        const result = await deleteMessageForEveryone(messageId, user.id);
        if (!result.ok) {
          const errors = {
            not_found: "Mesaj bulunamadı.",
            forbidden: "Yalnızca kendi mesajlarınızı herkesten silebilirsiniz.",
            expired: "Bu mesajı herkesten silme süresi doldu.",
          };
          return ack({ ok: false, error: errors[result.reason] });
        }
        ack({ ok: true });
        if (!result.changed) return;
        const audience = await getMessageAudience(result.conversationId, messageId);
        io.to(audience.map((m) => userRoom(m.userId))).emit("message:deleted", {
          conversationId: result.conversationId,
          messageId,
        });
        await removeAttachmentFiles(result.attachmentIds);
      } catch (error) {
        log.error("Mesaj silinemedi", { err: error, userId: user.id });
        ack({ ok: false, error: "Mesaj silinemedi." });
      }
    });

    socket.on("conversation:clear", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = clearConversationSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: "İstek geçersiz." });
        if (hitLimit(`clear:${user.id}`, 10, 10_000)) {
          return ack({ ok: false, error: "Çok hızlı işlem yapıyorsunuz. Biraz bekleyin." });
        }
        const { conversationId, hidden } = parsed.data;
        if (!(await clearConversation(conversationId, user.id, hidden))) {
          return ack({ ok: false, error: "Sohbet bulunamadı." });
        }
        ack({ ok: true });
        io.to(userRoom(user.id)).emit("conversation:cleared", { conversationId, hidden });
      } catch (error) {
        log.error("Sohbet temizlenemedi", { err: error, userId: user.id });
        ack({ ok: false, error: "Sohbet silinemedi." });
      }
    });

    socket.on("typing", async (payload) => {
      const parsed = typingSchema.safeParse(payload);
      if (!parsed.success || hitLimit(`typing:${socket.id}`, 20, 10_000)) return;
      try {
        const { conversationId, isTyping } = parsed.data;
        const memberIds = await getMemberIds(conversationId);
        if (!memberIds.includes(user.id)) return;
        const others = memberIds.filter((id) => id !== user.id);
        // Engellenen kişi, engelleyenin yazdığını görmesin (ve tersi).
        const blocked = await blockedAmong(user.id, others);
        const audience = others.filter((id) => !blocked.has(id)).map(userRoom);
        if (audience.length > 0) io.to(audience).emit("typing", { conversationId, userId: user.id, isTyping });
      } catch (error) {
        log.error("Yazıyor bilgisi iletilemedi", { err: error });
      }
    });

    socket.on("conversation:read", async (payload) => {
      const parsed = readSchema.safeParse(payload);
      if (!parsed.success) return;
      try {
        const { conversationId, messageId } = parsed.data;
        if (!(await isMember(conversationId, user.id))) return;
        const lastRead = await markRead(conversationId, user.id, messageId);
        if (lastRead === null) return;
        const memberIds = await getMemberIds(conversationId);
        io.to(memberIds.map(userRoom)).emit("conversation:read", {
          conversationId,
          userId: user.id,
          messageId: lastRead,
        });
      } catch (error) {
        log.error("Okundu bilgisi kaydedilemedi", { err: error });
      }
    });
  });

  setIO(io);
  return io;
}
