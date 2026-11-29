import { removeAttachmentFiles } from "./attachment-store";
import { getIO, userRoom } from "./io";

/** Group details changed: members refetch the list and the keys. */
export function emitConversationUpdated(conversationId: string, memberIds: string[]) {
  if (memberIds.length === 0) return;
  getIO()?.to(memberIds.map(userRoom)).emit("conversation:updated", { conversationId });
}

export function emitConversationRemoved(conversationId: string, userId: string) {
  getIO()?.to(userRoom(userId)).emit("conversation:removed", { conversationId });
}

export function emitConversationNew(conversationId: string, userIds: string[]) {
  if (userIds.length === 0) return;
  getIO()?.to(userIds.map(userRoom)).emit("conversation:new", { conversationId });
}

/** Shared notifications and file cleanup after leaving, removal or account deletion. */
export async function finishLeave(
  conversationId: string,
  leftUserId: string,
  result: { deleted: boolean; memberIds: string[]; attachmentIds: string[] },
) {
  emitConversationRemoved(conversationId, leftUserId);
  if (!result.deleted) emitConversationUpdated(conversationId, result.memberIds);
  await removeAttachmentFiles(result.attachmentIds);
}
