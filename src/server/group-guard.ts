import { z } from "zod";
import { jsonError } from "@/lib/auth";
import type { PublicUser } from "@/lib/types";
import { getMembership } from "./chat-service";

/**
 * Grup işlemleri için ortak denetim. Üye olmayan için sohbetin varlığı açığa çıkmasın diye 404 döner.
 * `admin` istenirse yönetici olmayan 403 alır.
 */
export async function requireGroup(rawId: string, me: PublicUser, { admin }: { admin: boolean }) {
  const id = z.uuid().safeParse(rawId);
  if (!id.success) return { error: jsonError("İstek geçersiz.", 400) } as const;
  const membership = await getMembership(id.data, me.id);
  if (!membership) return { error: jsonError("Sohbet bulunamadı.", 404) } as const;
  if (membership.type !== "group") return { error: jsonError("Bu işlem yalnızca gruplarda yapılabilir.", 400) } as const;
  if (admin && membership.role !== "admin") {
    return { error: jsonError("Bu işlemi yalnızca grup yöneticileri yapabilir.", 403) } as const;
  }
  return { conversationId: id.data, role: membership.role } as const;
}
