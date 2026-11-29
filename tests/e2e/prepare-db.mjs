// Creates the browser-test database if it does not exist yet; the server applies migrations on start.
import pg from "pg";

const target = new URL(process.env.DATABASE_URL);
const name = target.pathname.slice(1);
if (!/test|e2e/i.test(name)) {
  console.error(`Refusing to prepare "${name}": the browser-test database name must contain "test" or "e2e".`);
  process.exit(1);
}

const admin = new URL(target);
admin.pathname = "/postgres";
const client = new pg.Client({ connectionString: admin.toString() });
await client.connect();
const { rowCount } = await client.query("select 1 from pg_database where datname = $1", [name]);
if (rowCount === 0) await client.query(`create database "${name.replace(/"/g, '""')}"`);
await client.end();
