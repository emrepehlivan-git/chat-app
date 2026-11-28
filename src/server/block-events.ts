import { getContactIds } from "./chat-service";
import { getIO, userRoom } from "./io";
import { isOnline } from "./presence";

/**
 * Engel değişince iki tarafın çevrimiçi bilgisini düzeltir. Engellenen kişiye "engellendin" denmez;
 * yalnızca engelleyen çevrimdışı görünür.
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
  // Engel kalktı: kişiler hâlâ bir sohbeti paylaşıyorsa güncel durumu görsünler.
  if (!(await getContactIds(blockerId)).includes(blockedId)) return;
  io.to(userRoom(blockedId)).emit("presence:update", { userId: blockerId, online: isOnline(blockerId) });
  io.to(userRoom(blockerId)).emit("presence:update", { userId: blockedId, online: isOnline(blockedId) });
}
