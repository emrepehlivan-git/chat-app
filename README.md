# Sohbet

End-to-end encrypted direct and group messaging: Next.js 16, Socket.IO, PostgreSQL, Drizzle ORM, TanStack Query and Zustand.

## Running with Docker

```bash
cp .env.example .env   # fill in BETTER_AUTH_SECRET: openssl rand -base64 32
docker compose up --build
```

The app opens at http://localhost:3000. Migrations are applied automatically when the server starts.

| Variable | Default | Description |
| --- | --- | --- |
| `POSTGRES_PASSWORD` | `chat` | Database password. Always change it in production. |
| `BETTER_AUTH_SECRET` | (required) | Signs session cookies. Changing it signs everyone out. |
| `BETTER_AUTH_URL` | `http://localhost:3000` | The address the app is reached at from the browser. Requests are validated against this origin. |
| `COOKIE_SECURE` | `false` | Set to `true` behind HTTPS. Also enables HSTS and `upgrade-insecure-requests`. |
| `TRUST_PROXY` | `false` | Set to `true` behind a reverse proxy (nginx, Caddy). Rate limits read the client IP from the last `X-Forwarded-For` value, the one appended by the proxy. Do not enable without a proxy: anyone could bypass the limits with a spoofed IP. |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | (empty) | Web Push for notifications while the app is closed. Generate with `npx web-push generate-vapid-keys`. Without them, notifications only arrive while a tab is open. |
| `VAPID_SUBJECT` | `BETTER_AUTH_URL` | Contact address reported to push services (`mailto:` or `https:`). |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error`. |
| `REDIS_URL` | (empty) | Optional. With Redis, several app instances share Socket.IO rooms, rate limits and presence (see *Running several instances*). In Docker Compose: `docker compose --profile redis up` and `REDIS_URL=redis://redis:6379`. |
| `UPLOAD_DIR` | `data/uploads` | Directory for encrypted attachments. In Docker it lives in the `uploads` volume; include it in your backups. |
| `APP_PORT` | `3000` | External port of the app. |
| `DB_PORT` | `5432` | Database port on `127.0.0.1`. |

### Backup and restore

Messages live in the database and attachments in the `uploads` volume; a usable backup needs both.

```bash
npm run backup                              # writes backups/<UTC timestamp>/db.dump and uploads.tar.gz
KEEP=7 BACKUP_DIR=/mnt/backups npm run backup   # custom location, keeps only the 7 newest backups
npm run restore -- backups/20261130T120000Z     # replaces the current data; asks for confirmation
```

The backup runs while the app is up. The restore stops the app, replaces the database and the attachments, then starts it again; set `CONFIRM=yes` to skip the prompt in scripts. For scheduled backups, run `npm run backup` from cron and copy `backups/` off the machine: encrypted messages cannot be recovered from anywhere else.

## Local development

```bash
cp .env.example .env
docker compose up -d db
npm install
npm run dev
```

| Command | Purpose |
| --- | --- |
| `npm run dev` | Development server (Next + Socket.IO) |
| `npm run build` / `npm start` | Production build and start |
| `npm run typecheck` | Type checking |
| `npm run lint` | ESLint (Next core web vitals, TypeScript and React hooks rules) |
| `npm test` | Crypto and server unit tests (no database needed) |
| `npm run test:db` | Database tests, including the Socket.IO server with real sessions. They empty every table, so they only run against a database whose name contains `test`: `DATABASE_URL=postgres://chat:chat@127.0.0.1:5432/chat_test npm run test:db`. With `TEST_REDIS_URL` (e.g. `redis://127.0.0.1:6380/15`) the Redis tests run too, including two app instances exchanging messages through Redis. |
| `npm run db:generate` | Generates a new migration after `src/db/schema.ts` changes |
| `npm run db:studio` | Drizzle Studio |
| `npm run admin -- grant <username>` | Gives a user moderator rights (`revoke` takes them away). In Docker: `docker compose exec app node dist/admin.mjs grant <username>` |
| `npm run test:e2e` | Browser tests (Playwright, Chromium). Builds the app and starts it on port 3100 against the `chat_e2e` database, which it creates. Install the browser once with `npx playwright install chromium`. |

A Git `pre-push` hook (Husky, installed by `npm install`) runs the typecheck, lint, unit tests and a check that migrations match the schema; the push is aborted if any of them fails. Database tests also run when `TEST_DATABASE_URL` is set, for example `postgres://chat:chat@127.0.0.1:5432/chat_test`, and browser tests when `RUN_E2E=1` is set (they build the app, so they take a few minutes). To skip the hook once: `git push --no-verify`.

## Localization

All user-facing text (UI strings, server error messages, validation messages, push notification text) lives in `src/locales/tr.ts` and is accessed through `t` from `src/lib/i18n.ts`. No other file contains display text. Parameterised entries are functions, so their arguments are type-checked. The locale also provides the `Intl` locale tag, the `<html lang>` value and the character folding table used by search.

## Architecture

- **`server.ts`**: Runs Next and Socket.IO on the same HTTP server. Because of this custom server, Next's `standalone` output cannot be used.
- **`src/server/socket.ts`**: Real-time events. Messages are sent over the socket; history and lists come from REST.
- **`src/server/chat-service.ts`**: Database operations. Helpers called inside a transaction take the transaction as their executor, so a transaction never waits for a second pooled connection.
- **TanStack Query**: Server data (conversations, message pages). Socket events update the cache directly (`src/lib/chat-cache.ts`).
- **Zustand** (`src/stores/chat-store.ts`): Client-only state: connection, online users, typing, drafts, messages awaiting confirmation.
- **Security headers**: `src/proxy.ts` adds a per-request, nonce-based Content-Security-Policy to every page (scripts run only with Next's nonce), so pages are rendered dynamically. `next.config.mjs` adds `X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Cross-Origin-Opener-Policy` and `Permissions-Policy`.
- **Search**: The conversation list is filtered in the cache. In-conversation search runs in the browser because messages are encrypted; it downloads and decrypts up to the last 2000 messages. Both are diacritic- and case-insensitive (`src/lib/search.ts`). User search with an empty query only suggests people you already share a conversation with, so the user list cannot be enumerated. Matching anywhere in a name uses trigram indexes (`pg_trgm`, created by the migrations).
- **Profile**: Username uniqueness is checked while typing, but the database constraint is authoritative. Name changes reach people sharing a conversation through the `user:updated` event; changing the password signs out other sessions.
- **Groups**: The creator is an admin. Admins rename the group, add and remove members and appoint other admins; the last admin cannot step down. If the last admin leaves, the oldest member becomes admin; if the last member leaves, the group and its files are deleted. New members do not see messages from before they joined (those were never encrypted for them). Edits, reactions and deletions of such messages are not sent to them either.
- **Blocking and reporting**: A block works both ways. The two people cannot message each other in a direct conversation, cannot add each other to groups and do not see each other's presence or typing. The blocked person is not told. Reports go to the `user_reports` table; since the server cannot read messages, the reporter may decrypt recent messages on their own device and attach them (only the reported person's messages are accepted). Moderators review them at `/admin` (see *Moderation*).
- **Edits, replies, reactions**: A message can be edited for 15 minutes after it was sent; it is re-encrypted with the same `clientId`, and the "edited" label is part of the signed content. The quote of the replied-to message is part of the encrypted content too. Reactions are one of six fixed emoji, one per person.
- **Notifications**: With a tab open, an incoming message is decrypted in the browser and notified (optionally with a preview). With no tab open the server sends a Web Push; it cannot read the content, so it only says "<sender>: new message". A push subscription is tied to a session, so a signed-out or remotely revoked device gets no notifications. The tab title shows the unread count.
- **Sessions and account**: Open sessions are listed and revoked from Settings; a revoked device is disconnected immediately and its encryption key is removed from it. Better Auth's `/list-sessions` endpoint, which exposes session tokens to the browser, is disabled. "Delete account" permanently deletes the account, sent messages and files after password and username confirmation, in a single transaction; the other side's messages remain, and the conversation shows as "Deleted account" for them.
- **Presence**: Only sent to people sharing at least one conversation with no block between them.
- **Moderation** (`/admin`): Users with `users.is_admin` (granted with `npm run admin -- grant <username>`) see a link in Settings. The page lists open and resolved reports with the reporter, the reported account, its number of open reports, the note and any messages the reporter attached. A moderator can resolve or reopen a report, ban or unban the reported account, or delete it. A ban revokes every session at once and refuses new ones (checked when a session is created, so only after a correct password); messages and conversations stay. Moderators cannot act on themselves or on other moderators. Rights are read from the database on every request, and the page and its API answer 404 to everyone else. Every action is logged with the moderator's id.
- **Recovery codes**: In Settings a user can create a recovery code (32 characters, 160 random bits, shown once). The browser derives two independent values from it with HKDF: a verifier, which the server stores hashed with scrypt, and a key that seals a copy of the private keys. The server can check a code but cannot open that copy. On `/recover` (linked from sign-in) the code and a new password reset the account: the browser reopens the private keys with the code, seals them with the new password and only then sends the new password backup. The code is single-use, the reset signs out every device, and messages stay readable. If the encryption key changed after the code was created, the code still resets the password but the old messages cannot be opened; Settings says so and offers a new code.
- **Rate limits**: Kept in Redis when `REDIS_URL` is set (shared by every instance), otherwise in process memory; if Redis is unreachable the in-memory counter takes over. Sign-in is limited to 10 attempts per 15 minutes per IP + username (so nobody can lock your account with wrong attempts) and 50 per IP; sign-up to 5 per hour per IP; starting conversations to 20 per 10 minutes per user; user search to 60 per minute; profile updates to 20 per minute.
- **Reconnection**: If the server rejects a socket connection in middleware (e.g. rate limit or a transient database error), Socket.IO does not retry by itself; the client reconnects with exponential backoff up to 30 seconds.
- **Logging** (`src/lib/logger.ts`): In production every line is one JSON object (`time`, `level`, `scope`, `msg` and fields); in development a readable single line. HTTP requests are logged with method, path, status, duration and IP; static files and the health check are not. Errors caught in the browser (error pages and uncaught errors) reach the same log through `/api/client-errors` with `scope: "client"`. Message content, passwords and keys are never logged.
- **Error pages**: `src/app/error.tsx` (retry when a page crashes), `global-error.tsx` (when the root layout crashes, with inline styles) and `not-found.tsx`.
- **Authentication** (`src/lib/better-auth.ts`): Better Auth runs under `/api/auth/*` with username and password. Sessions are stored in the database and last 30 days, extended with use. The socket authenticates with the same cookie and is closed when the session is deleted. The app has no email; Better Auth requires one, so `users.email` is derived from the username.

## End-to-end encryption

Only the members of a conversation can read new messages; the server and database only see the encrypted envelope. There is no separate step for the user: keys are created at sign-up and restored on a new device at sign-in. The code lives in `src/lib/e2e/` and uses only the browser's WebCrypto API.

- **Identity**: Every user has an ECDH P-256 (encryption) and an ECDSA P-256 (signing) key pair. Private keys live in IndexedDB as non-extractable `CryptoKey` objects.
- **Messages**: AES-256-GCM with a random content key. The content key is wrapped separately for every member (the sender included) with an ephemeral ECDH key and HKDF, and the envelope is signed. Conversation, sender and `clientId` are bound into the encryption.
- **Multiple devices**: Private keys are encrypted with a key derived from the account password via PBKDF2 (600,000 iterations) and backed up on the server. At sign-in the browser opens the backup. When the password changes, the backup is re-encrypted in the same operation. On sign-out the key is removed from the device.
- **Attachments**: Encrypted in the browser with a per-file random key using AES-256-GCM and uploaded; the server only keeps encrypted bytes under a random id on disk (`UPLOAD_DIR`). The key, file name and type are inside the signed message, so the server cannot alter the file. Non-image files never open in the browser, they only download; SVG counts as a file for this reason. A file can be at most 50 MB, a message at most 10 files. Files uploaded but not sent within 24 hours are purged, and files on disk with no database row (left by a crash or an interrupted upload) are removed by the same hourly sweep. A sent file is only served to members who can see its message, so someone who joined a group later cannot download older files, even encrypted.
- **Forwarding**: The message is decrypted in the browser and re-encrypted for the target conversation's members; attachments are uploaded again. The "forwarded" label is part of the signed content; the original sender is not shown in the target conversation.
- **Deletion**: "Delete for me" removes the message from that user's view only. "Delete for everyone" is available to the sender for 48 hours; the envelope and attachments are permanently removed from the server and the row only remains for the "This message was deleted" marker. "Clear chat" removes the messages so far, and "Delete chat" also removes the conversation from the list, for that user only; other members are unaffected and no read receipt is sent. A deleted conversation returns to the list with only the new messages when a new one arrives.
- **Key changes**: If someone's key changes, messaging does not stop, and a "security code changed" notice appears in the chat. The lock icon in the conversation header shows the security code, which must look the same on both sides.
- **No plaintext fallback**: If a member has no key (has not signed in since the app was updated), messages cannot be sent to that conversation. Messages written before encryption existed remain plain text in the database.

### What it does not protect against

- **The password passes through the server**: The account password is sent to the server at sign-in and also opens the backup. After a database leak an attacker has to crack the password; weak passwords can be cracked. A server operator who logs sign-in requests or changes the code can reach messages.
- **The app code comes from the server**: A malicious server can ship code that leaks keys to the browser. This design mainly protects against database leaks. The CSP limits what injected content can do, but not what the server itself serves.
- **New keys are trusted on first sight**: A new key for a contact is accepted automatically and only a notice is shown. A malicious server could publish a key of its own for someone; comparing security codes over another channel detects this.
- **No forward secrecy**: Keys are long-lived. If a private key is compromised, older messages can be read too. That requires a ratcheting protocol such as Signal or MLS, which would replace the message format, the multi-device backup and group handling; it is out of scope for now.
- **A recovery code is as good as the password**: Whoever has it can reset the password and read the messages. It never reaches the server, but it has to be stored somewhere safe.
- **Metadata is visible**: The server sees who talks to whom and when, message and attachment sizes, the number of attachments, read and typing status, user and group names, group membership changes, blocks, that a message was edited and **reactions** (who left which emoji on which message). It does not see file names and types, which message was replied to or the reply quote.
- **Delete for everyone cannot recall copies**: The content leaves the server and open clients are told it was deleted, but copies the other side saved before, screenshots or copies kept by a modified client cannot be deleted.
- **Image metadata is kept**: Images are not re-encoded; EXIF data such as location reaches the recipients.
- **Secure contexts only**: Browsers only expose WebCrypto over HTTPS or on localhost. The app cannot be used when opened over `http://192.168...` on a LAN.

## Running several instances

Set `REDIS_URL` on every instance. Socket.IO then uses the Redis adapter, so an event emitted on one instance (a new message, a revoked session) reaches sockets on all of them; rate limits are shared; presence is kept per instance in a Redis sorted set refreshed every 20 seconds, so a user is online while any instance holds a connection, and an instance that dies without cleaning up stops counting after a minute. In addition:

- **Sticky sessions**: Socket.IO starts over HTTP long-polling, which needs every request of one connection to reach the same instance. Enable sticky sessions (by cookie or client IP) at the load balancer.
- **Shared files**: `UPLOAD_DIR` must be the same shared volume for every instance. The hourly cleanup is safe to run on several instances at once.
- **Migrations** run on start; start one instance first when deploying a schema change.

## Known limitations

Push notifications show no content while the app is closed (the server cannot read it). Group changes do not appear in the chat as system messages such as "X was added". If you stay in the same group as someone you blocked, group messages keep reaching both sides. Without `REDIS_URL` presence and rate limits live in process memory, so only one instance can run; with it, see *Running several instances*. Files are encrypted in browser memory, so the size limit is kept at 50 MB. There is no total storage quota per user. There is no email, so a forgotten password without a recovery code cannot be reset and the messages cannot be opened again.
