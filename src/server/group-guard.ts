import { z } from "zod";
import { t } from "@/lib/i18n";
import { jsonError } from "@/lib/auth";
import type { PublicUser } from "@/lib/types";
import { getMembership } from "./chat-service";

/**
 * Shared check for group operations. Non-members get 404 so the conversation's existence is not revealed.
 * With `admin`, non-admins get 403.
 */
export async function requireGroup(rawId: string, me: PublicUser, { admin }: { admin: boolean }) {
  const id = z.uuid().safeParse(rawId);
  if (!id.success) return { error: jsonError(t.errors.invalidRequest, 400) } as const;
  const membership = await getMembership(id.data, me.id);
  if (!membership) return { error: jsonError(t.errors.conversationNotFound, 404) } as const;
  if (membership.type !== "group") return { error: jsonError(t.errors.group.onlyGroups, 400) } as const;
  if (admin && membership.role !== "admin") {
    return { error: jsonError(t.errors.group.adminOnly, 403) } as const;
  }
  return { conversationId: id.data, role: membership.role } as const;
}
