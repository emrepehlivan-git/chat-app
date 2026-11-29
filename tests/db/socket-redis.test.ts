import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, test } from "node:test";
import { io as connectClient, type Socket } from "socket.io-client";
import type { ClientToServerEvents, ServerToClientEvents } from "@/lib/types";

/**
 * Two app instances in one process, each with its own HTTP and Socket.IO server, joined only through Redis.
 * Runs with TEST_REDIS_URL and a test DATABASE_URL.
 */
const redisUrl = process.env.TEST_REDIS_URL;
type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

describe("two instances sharing Redis", { skip: redisUrl ? false : "set TEST_REDIS_URL to run" }, () => {
  const servers: { http: HttpServer; url: string; close: () => Promise<void> }[] = [];
  const clients: Client[] = [];
  let helpers: typeof import("./helpers");
  let chat: typeof import("@/server/chat-service");
  let authModule: typeof import("@/lib/better-auth");

  before(async () => {
    process.env.REDIS_URL = redisUrl;
    helpers = await import("./helpers");
    chat = await import("@/server/chat-service");
    authModule = await import("@/lib/better-auth");
    const { createSocketServer } = await import("@/server/socket");
    for (let i = 0; i < 2; i++) {
      const http = createServer();
      const io = createSocketServer(http);
      await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
      servers.push({
        http,
        url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
        close: () => new Promise<void>((resolve) => io.close(() => resolve())),
      });
    }
  });
  beforeEach(() => helpers.resetDatabase());
  after(async () => {
    for (const client of clients) client.disconnect();
    // Let the servers finish their offline broadcasts before Redis goes away.
    await new Promise((resolve) => setTimeout(resolve, 300));
    for (const server of servers) await server.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const { closeRedis } = await import("@/server/redis");
    await closeRedis();
    const { pool } = await import("@/db");
    await pool.end();
    delete process.env.REDIS_URL;
  });

  async function signUp(name: string) {
    const username = `${name}_${randomUUID().slice(0, 6)}`.toLowerCase();
    const { headers, response } = await authModule.auth.api.signUpEmail({
      body: { name, username, email: "ignored@example.com", password: "correct horse battery" },
      headers: new Headers({ "x-client-ip": `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }),
      returnHeaders: true,
    });
    const cookie = headers
      .getSetCookie()
      .map((line) => line.split(";")[0])
      .join("; ");
    const keyId = await helpers.setKey(response.user.id, `k${randomUUID().replace(/-/g, "")}`);
    return { id: response.user.id, cookie, keyId };
  }

  function connect(serverIndex: number, cookie: string) {
    const client: Client = connectClient(servers[serverIndex].url, {
      path: "/socket.io",
      transports: ["websocket"],
      extraHeaders: { cookie },
      reconnection: false,
      forceNew: true,
    });
    clients.push(client);
    return new Promise<Client>((resolve, reject) => {
      client.once("connect", () => resolve(client));
      client.once("connect_error", reject);
    });
  }

  const once = <T>(client: Client, event: keyof ServerToClientEvents) =>
    new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No ${event}`)), 3000);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- generic event name.
      (client as any).once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });

  test("a message sent on one instance reaches a member connected to the other; presence crosses too", async () => {
    const [alice, bob] = await Promise.all([signUp("Alice"), signUp("Bob")]);
    const direct = (await chat.createDirectConversation(alice.id, bob.id))!;
    const b = await connect(1, bob.cookie);

    const online = once<{ userId: string; online: boolean }>(b, "presence:update");
    const a = await connect(0, alice.cookie);
    assert.deepEqual(await online, { userId: alice.id, online: true });

    const delivered = once<{ senderId: string }>(b, "message:new");
    const ack = await a.emitWithAck("message:send", {
      conversationId: direct.id,
      clientId: randomUUID(),
      envelope: helpers.fakeEnvelope(
        [
          { userId: alice.id, keyId: alice.keyId },
          { userId: bob.id, keyId: bob.keyId },
        ],
        alice.keyId,
      ),
      attachmentIds: [],
    });
    assert.equal(ack.ok, true);
    assert.equal((await delivered).senderId, alice.id);

    const offline = once<{ userId: string; online: boolean }>(b, "presence:update");
    a.disconnect();
    assert.deepEqual(await offline, { userId: alice.id, online: false });
  });
});
