import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

type Db = NodePgDatabase<typeof schema>;

// server.ts ile Next rotaları ayrı paketlenir ama aynı süreçte çalışır; tek havuz paylaşılsın.
const store = globalThis as unknown as { __chatDb?: Db; __chatPool?: Pool };

export const pool =
  store.__chatPool ?? new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    // Havuz doluysa istek sonsuza kadar beklemesin; hata dönsün ve günlüğe düşsün.
    connectionTimeoutMillis: 10_000,
  });
export const db: Db = store.__chatDb ?? drizzle({ client: pool, schema });

store.__chatPool = pool;
store.__chatDb = db;
