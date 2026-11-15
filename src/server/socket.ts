import type { Server as HttpServer } from "node:http";
import { Server } from "socket.io";
import { auth, toPublicUser } from "@/lib/better-auth";
import { hitLimit } from "@/lib/rate-limit";
import type { PublicUser, SendAck } from "@/lib/types";
import { clearConversationSchema, deleteMessageSchema, readSchema, sendMessageSchema, SOCKET_MAX_BYTES, typingSchema } from "@/lib/validation";
import { removeAttachmentFiles } from "./attachment-store";
import {
  AttachmentLinkError,
  clearConversation,
  deleteMessageForEveryone,
  getMemberIds,
  getMemberKeys,
  hideMessage,
  isMember,
  markRead,
  saveMessage,
} from "./chat-service";
import { type ChatServer, sessionRoom, setIO, userRoom } from "./io";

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

  // Kullanıcı başına açık bağlantı sayısı. Tek süreçlik; yatay ölçeklemede Redis adapter gerekir.
  const connectionCounts = new Map<string, number>();

  io.use(async (socket, next) => {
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
      console.error("Socket kimlik doğrulaması başarısız:", error);
      next(new Error("server_error"));
    }
  });

  io.on("connection", (socket) => {
    const user: PublicUser = socket.data.user;
    socket.join([userRoom(user.id), sessionRoom(socket.data.sessionId)]);

    const count = (connectionCounts.get(user.id) ?? 0) + 1;
    connectionCounts.set(user.id, count);
    socket.emit("presence:snapshot", [...connectionCounts.keys()]);
    if (count === 1) socket.broadcast.emit("presence:update", { userId: user.id, online: true });

    socket.on("disconnect", () => {
      const remaining = (connectionCounts.get(user.id) ?? 1) - 1;
      if (remaining > 0) {
        connectionCounts.set(user.id, remaining);
      } else {
        connectionCounts.delete(user.id);
        io.emit("presence:update", { userId: user.id, online: false });
      }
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

        // Her üye güncel anahtarıyla alıcı olmalı; yoksa biri mesajı okuyamaz. Güvenlik için değil
        // (o istemcidedir), bozuk zarfın geri dönüşü olmadan kaydedilmemesi için.
        const currentKeys = new Map(members.map((m) => [m.userId, m.keyId]));
        const recipientsCurrent =
          envelope.senderKeyId === currentKeys.get(user.id) &&
          envelope.recipients.length === members.length &&
          new Set(envelope.recipients.map((r) => r.userId)).size === members.length &&
          envelope.recipients.every((r) => currentKeys.get(r.userId) === r.keyId);
        if (!recipientsCurrent) {
          return ack({ ok: false, code: "stale_keys", error: "Sohbetteki şifreleme anahtarları değişti." });
        }

        const result = await saveMessage({ conversationId, clientId, envelope, attachmentIds, senderId: user.id });
        if (!result) return ack({ ok: false, error: "Mesaj kaydedilemedi." });

        ack({ ok: true, message: result.message });
        if (result.created) io.to(memberIds.map(userRoom)).emit("message:new", result.message);
      } catch (error) {
        if (error instanceof AttachmentLinkError) {
          return ack({ ok: false, error: "Ek dosyalar bulunamadı. Tekrar deneyin." });
        }
        console.error("Mesaj gönderilemedi:", error);
        ack({ ok: false, error: "Mesaj gönderilemedi." });
      }
    };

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
        const memberIds = await getMemberIds(result.conversationId);
        io.to(memberIds.map(userRoom)).emit("message:deleted", {
          conversationId: result.conversationId,
          messageId,
        });
        await removeAttachmentFiles(result.attachmentIds);
      } catch (error) {
        console.error("Mesaj silinemedi:", error);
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
        console.error("Sohbet temizlenemedi:", error);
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
        const others = memberIds.filter((id) => id !== user.id).map(userRoom);
        if (others.length > 0) io.to(others).emit("typing", { conversationId, userId: user.id, isTyping });
      } catch (error) {
        console.error("Yazıyor bilgisi iletilemedi:", error);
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
        console.error("Okundu bilgisi kaydedilemedi:", error);
      }
    });
  });

  setIO(io);
  return io;
}
