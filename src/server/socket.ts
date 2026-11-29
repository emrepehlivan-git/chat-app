import type { Server as HttpServer } from "node:http";
import { createAdapter } from "@socket.io/redis-adapter";
import { Server } from "socket.io";
import { auth, toPublicUser } from "@/lib/better-auth";
import { t } from "@/lib/i18n";
import { logger } from "@/lib/logger";
import { hitLimit } from "@/lib/rate-limit";
import type { PublicUser, SendAck } from "@/lib/types";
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
  NotMemberError,
  StaleRecipientsError,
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
import { recipientsCurrent } from "./recipients";
import { type ChatServer, sessionRoom, setIO, userRoom } from "./io";
import { connect, disconnect, presenceAudience, presenceSnapshot } from "./presence";
import { duplicateRedis, getRedis } from "./redis";
import { notifyOffline } from "./push";

const log = logger.child("socket");

function isSameOrigin(origin: string | undefined, host: string | undefined, forwardedHost: unknown) {
  // Non-browser clients send no Origin; the session cookie still authenticates them.
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host;
    return originHost === host || originHost === forwardedHost;
  } catch {
    return false;
  }
}

/** Reasons a direct conversation cannot be messaged. In groups a block only prevents adding. */
async function directSendBlocker(conversationId: string, senderId: string, memberIds: string[]) {
  const info = await getConversationInfo(conversationId);
  if (info?.type !== "direct") return null;
  const others = memberIds.filter((id) => id !== senderId);
  if (others.length === 0) return t.errors.message.accountDeleted;
  if ((await blockedAmong(senderId, others)).size > 0) return t.errors.message.blocked;
  return null;
}

async function pushNewMessage(conversationId: string, sender: PublicUser, memberIds: string[]) {
  const info = await getConversationInfo(conversationId);
  if (!info) return;
  const recipients = memberIds.filter((id) => id !== sender.id);
  await notifyOffline(
    recipients,
    info.type === "group"
      ? { title: info.name ?? t.push.groupFallbackTitle, body: t.push.groupBody(sender.displayName), conversationId }
      : { title: sender.displayName, body: t.push.newMessage, conversationId },
  );
}

export function createSocketServer(httpServer: HttpServer): ChatServer {
  const io: ChatServer = new Server(httpServer, {
    path: "/socket.io",
    serveClient: false,
    maxHttpBufferSize: SOCKET_MAX_BYTES,
    // Next's dev HMR connection goes through the same server; leave it alone.
    destroyUpgrade: false,
    allowRequest: (req, callback) => {
      callback(null, isSameOrigin(req.headers.origin, req.headers.host, req.headers["x-forwarded-host"]));
    },
  });

  // With Redis, rooms span every instance: an emit or disconnectSockets() on one reaches sockets on all.
  const pub = getRedis();
  const sub = duplicateRedis();
  if (pub && sub) {
    io.adapter(createAdapter(pub, sub, { key: "chat:socket.io" }));
    log.info("Socket.IO Redis adapter enabled");
  }

  io.use(async (socket, next) => {
    const ip = resolveClientIp(socket.request);
    if (await hitLimit(`socket-connect:${ip}`, 60, 60_000)) return next(new Error("rate_limited"));
    try {
      // A socket response cannot set cookies; leave session renewal to REST requests so cookie and row stay in sync.
      const session = await auth.api.getSession({
        headers: new Headers({ cookie: socket.handshake.headers.cookie ?? "" }),
        query: { disableRefresh: true },
      });
      if (!session) return next(new Error("unauthorized"));
      socket.data.user = toPublicUser(session.user);
      socket.data.sessionId = session.session.id;
      next();
    } catch (error) {
      log.error("Socket authentication failed", { err: error, ip });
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
        .catch((error) => log.error("Failed to send presence snapshot", { err: error, userId: user.id }));

    // Registered before any await, so a disconnect during the presence write is not missed.
    const connected = connect(user.id);
    socket.on("disconnect", () => {
      void connected
        .then(() => disconnect(user.id))
        .then((wentOffline) => (wentOffline ? announcePresence(user.id, false) : undefined))
        .catch((error) => log.error("Failed to broadcast offline status", { err: error }));
    });
    void connected
      .then((cameOnline) => {
        void sendSnapshot();
        return cameOnline ? announcePresence(user.id, true) : undefined;
      })
      .catch((error) => log.error("Failed to broadcast online status", { err: error }));

    socket.on("presence:sync", async () => {
      if (await hitLimit(`presence-sync:${socket.id}`, 10, 10_000)) return;
      void sendSnapshot();
    });

    // If database queries race, ids stop following send order and messages get shuffled;
    // so each connection's messages are processed one at a time.
    let sendQueue: Promise<void> = Promise.resolve();
    socket.on("message:send", (payload, ack) => {
      if (typeof ack !== "function") return;
      sendQueue = sendQueue.then(() => handleSend(payload, ack));
    });

    const handleSend = async (payload: unknown, ack: (result: SendAck) => void) => {
      try {
        const parsed = sendMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: t.errors.message.invalid });
        if (await hitLimit(`send:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: t.errors.message.sendTooFast });
        }

        const { conversationId, clientId, envelope, attachmentIds } = parsed.data;
        const members = await getMemberKeys(conversationId);
        const memberIds = members.map((m) => m.userId);
        if (!memberIds.includes(user.id)) return ack({ ok: false, error: t.errors.noAccess });

        const blocker = await directSendBlocker(conversationId, user.id, memberIds);
        if (blocker) return ack({ ok: false, code: "blocked", error: blocker });

        if (!recipientsCurrent(envelope, members, user.id)) {
          return ack({ ok: false, code: "stale_keys", error: t.errors.message.staleKeys, memberIds });
        }

        const result = await saveMessage({ conversationId, clientId, envelope, attachmentIds, senderId: user.id });
        if (!result) return ack({ ok: false, error: t.errors.message.saveFailed });

        ack({ ok: true, message: result.message });
        if (result.created) {
          io.to(memberIds.map(userRoom)).emit("message:new", result.message);
          pushNewMessage(conversationId, user, memberIds).catch((error) =>
            log.error("Failed to prepare push notification", { err: error, conversationId }),
          );
        }
      } catch (error) {
        if (error instanceof AttachmentLinkError) {
          return ack({ ok: false, error: t.errors.message.attachmentsMissing });
        }
        // The members or their keys changed between the first check and the transaction.
        if (error instanceof StaleRecipientsError) {
          return ack({ ok: false, code: "stale_keys", error: t.errors.message.staleKeys, memberIds: error.memberIds });
        }
        if (error instanceof NotMemberError) return ack({ ok: false, error: t.errors.noAccess });
        log.error("Failed to send message", { err: error, userId: user.id });
        ack({ ok: false, error: t.errors.message.sendFailed });
      }
    };

    socket.on("message:edit", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = editMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: t.errors.invalidRequest });
        if (await hitLimit(`edit:${user.id}`, 20, 10_000)) {
          return ack({ ok: false, error: t.errors.tooFastWait });
        }
        const { messageId, envelope } = parsed.data;

        // Check access before keys, so nothing leaks about someone else's conversation.
        const meta = await getMessageMeta(messageId);
        if (!meta || !(await isMember(meta.conversationId, user.id))) {
          return ack({ ok: false, error: t.errors.messageNotFound });
        }
        const blocker = await directSendBlocker(meta.conversationId, user.id, await getMemberIds(meta.conversationId));
        if (blocker) return ack({ ok: false, code: "blocked", error: blocker });
        // Edits are encrypted only for those who can see the message; a later joiner must not read it.
        const audience = await getMessageAudience(meta.conversationId, messageId);
        const audienceIds = audience.map((m) => m.userId);
        if (!audienceIds.includes(user.id)) return ack({ ok: false, error: t.errors.messageNotFound });
        if (!recipientsCurrent(envelope, audience, user.id)) {
          return ack({
            ok: false,
            code: "stale_keys",
            error: t.errors.message.staleKeys,
            memberIds: audienceIds,
          });
        }

        const result = await editMessage(messageId, user.id, envelope);
        if (!result.ok) {
          const errors = {
            not_found: t.errors.messageNotFound,
            forbidden: t.errors.message.editForbidden,
            expired: t.errors.message.editExpired,
            deleted: t.errors.message.notEditable,
          };
          return ack({ ok: false, error: errors[result.reason] });
        }
        ack({ ok: true, message: result.message });
        io.to(audienceIds.map(userRoom)).emit("message:edited", result.message);
      } catch (error) {
        log.error("Failed to edit message", { err: error, userId: user.id });
        ack({ ok: false, error: t.errors.message.editFailed });
      }
    });

    socket.on("message:react", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = reactSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: t.errors.invalidRequest });
        if (await hitLimit(`react:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: t.errors.tooFastWait });
        }
        const { messageId, emoji } = parsed.data;
        const result = await setReaction(messageId, user.id, emoji);
        if (!result.ok) {
          return ack({
            ok: false,
            error: result.reason === "blocked" ? t.errors.message.blocked : t.errors.messageNotFound,
          });
        }
        const { conversationId } = result;
        ack({ ok: true });
        const audience = await getMessageAudience(conversationId, messageId);
        io.to(audience.map((m) => userRoom(m.userId))).emit("message:reaction", { conversationId, messageId, userId: user.id, emoji });
      } catch (error) {
        log.error("Failed to save reaction", { err: error, userId: user.id });
        ack({ ok: false, error: t.errors.message.reactionFailed });
      }
    });

    socket.on("message:delete", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = deleteMessageSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: t.errors.invalidRequest });
        if (await hitLimit(`delete:${user.id}`, 30, 10_000)) {
          return ack({ ok: false, error: t.errors.message.deleteTooFast });
        }
        const { messageId, scope } = parsed.data;

        if (scope === "me") {
          const conversationId = await hideMessage(messageId, user.id);
          if (!conversationId) return ack({ ok: false, error: t.errors.messageNotFound });
          ack({ ok: true });
          io.to(userRoom(user.id)).emit("message:hidden", { conversationId, messageId });
          return;
        }

        const result = await deleteMessageForEveryone(messageId, user.id);
        if (!result.ok) {
          const errors = {
            not_found: t.errors.messageNotFound,
            forbidden: t.errors.message.deleteForbidden,
            expired: t.errors.message.deleteExpired,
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
        log.error("Failed to delete message", { err: error, userId: user.id });
        ack({ ok: false, error: t.errors.message.deleteFailed });
      }
    });

    socket.on("conversation:clear", async (payload, ack) => {
      if (typeof ack !== "function") return;
      try {
        const parsed = clearConversationSchema.safeParse(payload);
        if (!parsed.success) return ack({ ok: false, error: t.errors.invalidRequest });
        if (await hitLimit(`clear:${user.id}`, 10, 10_000)) {
          return ack({ ok: false, error: t.errors.tooFastWait });
        }
        const { conversationId, hidden } = parsed.data;
        if (!(await clearConversation(conversationId, user.id, hidden))) {
          return ack({ ok: false, error: t.errors.conversationNotFound });
        }
        ack({ ok: true });
        io.to(userRoom(user.id)).emit("conversation:cleared", { conversationId, hidden });
      } catch (error) {
        log.error("Failed to clear conversation", { err: error, userId: user.id });
        ack({ ok: false, error: t.errors.conversation.clearFailed });
      }
    });

    socket.on("typing", async (payload) => {
      const parsed = typingSchema.safeParse(payload);
      if (!parsed.success || (await hitLimit(`typing:${socket.id}`, 20, 10_000))) return;
      try {
        const { conversationId, isTyping } = parsed.data;
        const memberIds = await getMemberIds(conversationId);
        if (!memberIds.includes(user.id)) return;
        const others = memberIds.filter((id) => id !== user.id);
        // A blocked user must not see the blocker typing (and vice versa).
        const blocked = await blockedAmong(user.id, others);
        const audience = others.filter((id) => !blocked.has(id)).map(userRoom);
        if (audience.length > 0) io.to(audience).emit("typing", { conversationId, userId: user.id, isTyping });
      } catch (error) {
        log.error("Failed to relay typing status", { err: error });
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
        log.error("Failed to save read receipt", { err: error });
      }
    });
  });

  setIO(io);
  return io;
}
