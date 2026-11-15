import type { Server } from "socket.io";
import type { ClientToServerEvents, ServerToClientEvents } from "@/lib/types";

export type ChatServer = Server<ClientToServerEvents, ServerToClientEvents>;

// Rota işleyicileri server.ts ile aynı modül örneğini paylaşmaz; sunucuya globalThis üzerinden ulaşırlar.
const store = globalThis as unknown as { __chatIO?: ChatServer };

export const setIO = (io: ChatServer) => {
  store.__chatIO = io;
};
export const getIO = () => store.__chatIO ?? null;

export const userRoom = (userId: string) => `user:${userId}`;
export const sessionRoom = (sessionId: string) => `session:${sessionId}`;
