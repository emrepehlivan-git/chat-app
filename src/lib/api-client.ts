import type {
  KeyBackup,
  KeyBundle,
  OwnKeyRecord,
  PublicUser,
  WireConversationSummary,
  WireMessagePage,
} from "./types";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly field?: string,
  ) {
    super(message);
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (response.status === 401 && typeof window !== "undefined" && window.location.pathname.startsWith("/chat")) {
      window.location.assign("/login");
    }
    throw new ApiError(data?.error ?? "Bir sorun oluştu. Tekrar deneyin.", response.status, data?.field);
  }
  return data as T;
}

const post = <T>(url: string, body?: unknown) =>
  request<T>(url, { method: "POST", body: body === undefined ? undefined : JSON.stringify(body) });

const patch = <T>(url: string, body: unknown) =>
  request<T>(url, { method: "PATCH", body: JSON.stringify(body) });

/** fetch yükleme ilerlemesi vermez; büyük dosyalarda kullanıcı ilerlemeyi görmeli. */
function uploadBytes(url: string, body: ArrayBuffer, onProgress: (fraction: number) => void) {
  return new Promise<{ id: string }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onerror = () => reject(new ApiError("Dosya yüklenemedi. Bağlantınızı kontrol edin.", 0));
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) return resolve(xhr.response);
      if (xhr.status === 401) window.location.assign("/login");
      reject(new ApiError(xhr.response?.error ?? "Dosya yüklenemedi.", xhr.status));
    };
    xhr.send(body);
  });
}

export const api = {
  uploadAttachment: (conversationId: string, ciphertext: ArrayBuffer, onProgress: (fraction: number) => void) =>
    uploadBytes(`/api/conversations/${conversationId}/attachments`, ciphertext, onProgress),
  attachment: async (id: string, signal?: AbortSignal) => {
    const response = await fetch(`/api/attachments/${id}`, { signal });
    if (!response.ok) throw new ApiError("Dosya indirilemedi.", response.status);
    return response.arrayBuffer();
  },
  // Şifreli yanıtlar: bileşenler bunları değil, src/lib/e2e/session.ts içindeki çözen sürümleri kullanır.
  conversations: () =>
    request<{ conversations: WireConversationSummary[] }>("/api/conversations").then((r) => r.conversations),
  messages: (conversationId: string, before?: number, signal?: AbortSignal, limit?: number) => {
    const params = new URLSearchParams();
    if (before) params.set("before", String(before));
    if (limit) params.set("limit", String(limit));
    const query = params.size > 0 ? `?${params}` : "";
    return request<WireMessagePage>(`/api/conversations/${conversationId}/messages${query}`, { signal });
  },
  keys: (userIds: string[]) =>
    request<{ keys: KeyBundle[] }>(`/api/keys?userIds=${userIds.join(",")}`).then((r) => r.keys),
  myKey: () => request<{ userId: string; key: OwnKeyRecord | null }>("/api/keys/me"),
  publishKey: (body: {
    keyId: string;
    encryptionKey: string;
    signingKey: string;
    backup: KeyBackup;
    password: string;
    expectedCurrentKeyId: string | null;
  }) => post<{ ok: true }>("/api/keys/me", body),
  searchUsers: (q: string, signal?: AbortSignal) =>
    request<{ users: PublicUser[] }>(`/api/users?q=${encodeURIComponent(q)}`, { signal }).then((r) => r.users),
  usernameAvailable: (username: string, signal?: AbortSignal) =>
    request<{ available: boolean }>(`/api/users/availability?username=${encodeURIComponent(username)}`, {
      signal,
    }),
  updateProfile: (body: {
    displayName: string;
    username: string;
    currentPassword?: string;
    newPassword?: string;
    keyBackup?: { keyId: string; backup: KeyBackup };
  }) => patch<{ user: PublicUser }>("/api/users/me", body),
  createDirect: (userId: string) => post<{ id: string }>("/api/conversations", { type: "direct", userId }),
  createGroup: (name: string, memberIds: string[]) =>
    post<{ id: string }>("/api/conversations", { type: "group", name, memberIds }),
};
