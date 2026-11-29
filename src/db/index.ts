import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

type Db = NodePgDatabase<typeof schema>;

// server.ts and the Next routes are bundled separately but run in one process; share a single pool.
const store = globalThis as unknown as { __chatDb?: Db; __chatPool?: Pool };

export const pool =
  store.__chatPool ?? new Pool({
    connectionString: process.env.DATABASE_URL,
    max: 10,
    // When the pool is exhausted, fail and log instead of waiting forever.
    connectionTimeoutMillis: 10_000,
  });
export const db: Db = store.__chatDb ?? drizzle({ client: pool, schema });

store.__chatPool = pool;
store.__chatDb = db;
