import { createServer } from "node:http";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import next from "next";
import { db, pool } from "@/db";
import { logger } from "@/lib/logger";
import { purgeOrphanAttachments, purgeStrayFiles } from "@/server/attachment-store";
import { stampClientIp } from "@/server/client-ip";
import { startPresenceHeartbeat } from "@/server/presence";
import { closeRedis, redisUrl } from "@/server/redis";
import { createSocketServer } from "@/server/socket";

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";
const log = logger.child("server");
const httpLog = logger.child("http");

// Keep static assets and HMR out of the request log.
const QUIET_PATHS = /^\/(_next\/|favicon|icon|sw\.js|api\/health)/;

async function main() {
  await migrate(db, { migrationsFolder: "./drizzle" });
  log.info("Migrations applied");

  // Uploads that were never sent, and files whose row is gone, must not pile up on disk.
  const sweep = async () => {
    await purgeOrphanAttachments().catch((error) => log.error("Failed to purge orphaned attachments", { err: error }));
    await purgeStrayFiles().catch((error) => log.error("Failed to purge stray attachment files", { err: error }));
  };
  void sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();

  const app = next({ dev, hostname, port });
  await app.prepare();
  const handle = app.getRequestHandler();

  const httpServer = createServer((req, res) => {
    const ip = stampClientIp(req);
    const started = performance.now();
    res.once("finish", () => {
      const path = (req.url ?? "").split("?")[0];
      if (QUIET_PATHS.test(path) && res.statusCode < 500) return;
      const fields = {
        method: req.method,
        path,
        status: res.statusCode,
        ms: Math.round(performance.now() - started),
        ip,
      };
      if (res.statusCode >= 500) httpLog.error("Request", fields);
      else if (res.statusCode >= 400 && res.statusCode !== 401 && res.statusCode !== 404) httpLog.warn("Request", fields);
      else httpLog.info("Request", fields);
    });

    handle(req, res).catch((error) => {
      log.error("Request handling failed", { err: error, path: req.url });
      res.statusCode = 500;
      res.end("Internal Server Error");
    });
  });

  const io = createSocketServer(httpServer);
  const stopPresence = startPresenceHeartbeat();

  httpServer.listen(port, hostname, () => {
    log.info(`Server ready: http://localhost:${port}`, {
      mode: dev ? "development" : "production",
      redis: Boolean(redisUrl()),
    });
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    log.info("Shutting down", { signal });
    // io.close() also closes the HTTP server.
    io.close(async () => {
      await stopPresence();
      await closeRedis();
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => log.error("Unhandled promise rejection", { err: reason }));
  process.on("uncaughtException", (error) => {
    log.error("Uncaught exception", { err: error });
    process.exit(1);
  });
}

main().catch((error) => {
  log.error("Server failed to start", { err: error });
  process.exit(1);
});
