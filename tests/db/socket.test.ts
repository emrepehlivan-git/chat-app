import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type Server as HttpServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import { io as connectClient, type Socket } from "socket.io-client";
import { pool } from "@/db";
import { auth } from "@/lib/better-auth";
import { t } from "@/lib/i18n";
import type { ClientToServerEvents, ServerToClientEvents } from "@/lib/types";
import { setBanned } from "@/server/account-service";
import { blockUser, createDirectConversation } from "@/server/chat-service";
import { CLIENT_IP_HEADER } from "@/server/client-ip";
import type { ChatServer } from "@/server/io";
import { createSocketServer } from "@/server/socket";
import { fakeEnvelope, resetDatabase, setKey } from "./helpers";

/** The real Socket.IO server and Better Auth sessions, against the test database. */

type Client = Socket<ServerToClientEvents, ClientToServerEvents>;

let http: HttpServer;
let io: ChatServer;
let url: string;
const clients: Client[] = [];

before(async () => {
  http = createServer();
  io = createSocketServer(http);
  await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
  url = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
beforeEach(resetDatabase);
afterEach(() => {
  for (const client of clients.splice(0)) client.disconnect();
});
after(async () => {
  await new Promise<void>((resolve) => io.close(() => resolve()));
  await pool.end();
});

/** Signs up through Better Auth and returns the session cookie. Each user gets its own IP for the sign-up limit. */
async function signUp(name: string) {
  const username = `${name}_${randomUUID().slice(0, 6)}`.toLowerCase();
  const { headers, response } = await auth.api.signUpEmail({
    body: { name, username, email: "ignored@example.com", password: "correct horse battery" },
    headers: new Headers({ [CLIENT_IP_HEADER]: `10.0.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }),
    returnHeaders: true,
  });
  const cookie = headers
    .getSetCookie()
    .map((line) => line.split(";")[0])
    .join("; ");
  // Key ids must pass the envelope schema (base64).
  const keyId = await setKey(response.user.id, `k${randomUUID().replace(/-/g, "")}`);
  return { id: response.user.id, cookie, keyId };
}

function connect(cookie?: string) {
  const client: Client = connectClient(url, {
    path: "/socket.io",
    transports: ["websocket"],
    extraHeaders: cookie ? { cookie } : {},
    reconnection: false,
    forceNew: true,
  });
  clients.push(client);
  return client;
}

const connected = (client: Client) =>
  new Promise<void>((resolve, reject) => {
    client.once("connect", () => resolve());
    client.once("connect_error", reject);
  });

function next<E extends keyof ServerToClientEvents>(client: Client, event: E, timeoutMs = 3000) {
  return new Promise<Parameters<ServerToClientEvents[E]>[0]>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No ${String(event)} within ${timeoutMs} ms`)), timeoutMs);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the typed overloads cannot express a generic event.
    (client as any).once(event, (payload: Parameters<ServerToClientEvents[E]>[0]) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe("socket server", () => {
  test("refuses a connection without a session", async () => {
    await assert.rejects(connected(connect()), /unauthorized/);
  });

  test("delivers a message to the other member and asks for a re-encrypt when the recipients are wrong", async () => {
    const [alice, bob] = await Promise.all([signUp("Alice"), signUp("Bob")]);
    const direct = (await createDirectConversation(alice.id, bob.id))!;
    const a = connect(alice.cookie);
    const b = connect(bob.cookie);
    await Promise.all([connected(a), connected(b)]);

    const stale = await a.emitWithAck("message:send", {
      conversationId: direct.id,
      clientId: randomUUID(),
      envelope: fakeEnvelope([{ userId: alice.id, keyId: alice.keyId }], alice.keyId),
      attachmentIds: [],
    });
    assert.equal(stale.ok, false);
    assert.equal(!stale.ok && stale.code, "stale_keys");
    assert.deepEqual(!stale.ok && stale.memberIds?.sort(), [alice.id, bob.id].sort());

    const delivered = next(b, "message:new");
    const sent = await a.emitWithAck("message:send", {
      conversationId: direct.id,
      clientId: randomUUID(),
      envelope: fakeEnvelope(
        [
          { userId: alice.id, keyId: alice.keyId },
          { userId: bob.id, keyId: bob.keyId },
        ],
        alice.keyId,
      ),
      attachmentIds: [],
    });
    assert.equal(sent.ok, true);
    assert.equal((await delivered).senderId, alice.id);
  });

  test("refuses a reaction across a block in a direct conversation", async () => {
    const [alice, bob] = await Promise.all([signUp("Alice"), signUp("Bob")]);
    const direct = (await createDirectConversation(alice.id, bob.id))!;
    const a = connect(alice.cookie);
    const b = connect(bob.cookie);
    await Promise.all([connected(a), connected(b)]);
    const sent = await a.emitWithAck("message:send", {
      conversationId: direct.id,
      clientId: randomUUID(),
      envelope: fakeEnvelope(
        [
          { userId: alice.id, keyId: alice.keyId },
          { userId: bob.id, keyId: bob.keyId },
        ],
        alice.keyId,
      ),
      attachmentIds: [],
    });
    assert.ok(sent.ok);

    await blockUser(alice.id, bob.id);
    const reaction = await b.emitWithAck("message:react", { messageId: sent.message.id, emoji: "👍" });
    assert.deepEqual(reaction, { ok: false, error: t.errors.message.blocked });
  });

  test("announces presence to contacts and drops a banned user's sockets", async () => {
    const [alice, bob] = await Promise.all([signUp("Alice"), signUp("Bob")]);
    await createDirectConversation(alice.id, bob.id);
    const b = connect(bob.cookie);
    await connected(b);

    const online = next(b, "presence:update");
    const a = connect(alice.cookie);
    await connected(a);
    assert.deepEqual(await online, { userId: alice.id, online: true });

    const offline = next(b, "presence:update");
    const dropped = new Promise<void>((resolve) => a.once("disconnect", () => resolve()));
    await setBanned(alice.id, true);
    await dropped;
    assert.deepEqual(await offline, { userId: alice.id, online: false });
    await assert.rejects(connected(connect(alice.cookie)), /unauthorized/, "the session is gone");
  });

  test("a banned account cannot sign in", async () => {
    const alice = await signUp("Alice");
    await setBanned(alice.id, true);
    const [{ username }] = await pool
      .query<{ username: string }>("select username from users where id = $1", [alice.id])
      .then((r) => r.rows);
    await assert.rejects(
      auth.api.signInUsername({
        body: { username, password: "correct horse battery" },
        headers: new Headers({ [CLIENT_IP_HEADER]: "10.9.9.9" }),
      }),
      (error: unknown) => (error as { body?: { message?: string } }).body?.message === t.errors.account.banned,
    );
  });
});
