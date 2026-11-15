import { createServer } from "node:http";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import next from "next";
import { db, pool } from "@/db";
import { purgeOrphanAttachments } from "@/server/attachment-store";
import { createSocketServer } from "@/server/socket";

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);
const hostname = process.env.HOST ?? "0.0.0.0";

async function main() {
  await migrate(db, { migrationsFolder: "./drizzle" });

  // Yüklenip hiç gönderilmeyen dosyalar diskte birikmesin.
  const sweep = () =>
    purgeOrphanAttachments().catch((error) => console.error("Sahipsiz ekler temizlenemedi:", error));
  void sweep();
  setInterval(sweep, 60 * 60 * 1000).unref();

  const app = next({ dev, hostname, port });
  await app.prepare();
  const handle = app.getRequestHandler();

  const httpServer = createServer((req, res) => {
    handle(req, res).catch((error) => {
      console.error("İstek işlenemedi:", error);
      res.statusCode = 500;
      res.end("Internal Server Error");
    });
  });

  const io = createSocketServer(httpServer);

  httpServer.listen(port, hostname, () => {
    console.log(`> Sunucu hazır: http://localhost:${port} (${dev ? "geliştirme" : "üretim"})`);
  });

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    // io.close() HTTP sunucusunu da kapatır.
    io.close(async () => {
      await pool.end();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10_000).unref();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  console.error("Sunucu başlatılamadı:", error);
  process.exit(1);
});
