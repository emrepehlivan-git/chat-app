import { createServer } from "node:http";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import next from "next";
import { db, pool } from "@/db";
import { logger } from "@/lib/logger";
import { purgeOrphanAttachments } from "@/server/attachment-store";
import { stampClientIp } from "@/server/client-ip";
import { createSocketServer } from "@/server/socket";

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";
const log = logger.child("server");
const httpLog = logger.child("http");

// Statik dosyalar ve HMR günlüğü boğmasın.
const QUIET_PATHS = /^\/(_next\/|favicon|icon|sw\.js|api\/health)/;

async function main() {
  await migrate(db, { migrationsFolder: "./drizzle" });
  log.info("Migration'lar uygulandı");

  // Yüklenip hiç gönderilmeyen dosyalar diskte birikmesin.
  const sweep = () =>
    purgeOrphanAttachments().catch((error) => log.error("Sahipsiz ekler temizlenemedi", { err: error }));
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
      if (res.statusCode >= 500) httpLog.error("İstek", fields);
      else if (res.statusCode >= 400 && res.statusCode !== 401 && res.statusCode !== 404) httpLog.warn("İstek", fields);
      else httpLog.info("İstek", fields);
    });

    handle(req, res).catch((error) => {
      log.error("İstek işlenemedi", { err: error, path: req.url });
      res.statusCode = 500;
      res.end("Internal Server Error");
    });
  });

  const io = createSocketServer(httpServer);

  httpServer.listen(port, hostname, () => {
    log.info(`Sunucu hazır: http://localhost:${port}`, { mode: dev ? "development" : "production" });
  });

  let closing = false;
  const shutdown = (signal: string) => {
    if (closing) return;
    closing = true;
    log.info("Kapatılıyor", { signal });
    // io.close() HTTP sunucusunu da kapatır.
    io.close(async () => {
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("unhandledRejection", (reason) => log.error("Yakalanmamış promise hatası", { err: reason }));
  process.on("uncaughtException", (error) => {
    log.error("Yakalanmamış hata", { err: error });
    process.exit(1);
  });
}

main().catch((error) => {
  log.error("Sunucu başlatılamadı", { err: error });
  process.exit(1);
});
