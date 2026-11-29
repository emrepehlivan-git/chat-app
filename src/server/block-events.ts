import { getContactIds } from "./chat-service";
import { getIO, userRoom } from "./io";
import { onlineAmong } from "./presence";

/**
 * Fixes both sides' presence after a block change. The blocked user is never told they were blocked;
 * the blocker simply appears offline.
 */
export async function applyBlockPresence(blockerId: string, blockedId: string, blocked: boolean) {
  const io = getIO();
  if (!io) return;
  io.to(userRoom(blockerId)).emit("blocks:updated");
  if (blocked) {
    io.to(userRoom(blockedId)).emit("presence:update", { userId: blockerId, online: false });
    io.to(userRoom(blockerId)).emit("presence:update", { userId: blockedId, online: false });
    return;
  }
  // Block lifted: if they still share a conversation, show each other's current status.
  if (!(await getContactIds(blockerId)).includes(blockedId)) return;
  const online = await onlineAmong([blockerId, blockedId]);
  io.to(userRoom(blockedId)).emit("presence:update", { userId: blockerId, online: online.has(blockerId) });
  io.to(userRoom(blockerId)).emit("presence:update", { userId: blockedId, online: online.has(blockedId) });
}
