import { pool } from "@/db";
import { setAdminByUsername } from "@/server/admin-service";

/**
 * Grants or revokes moderator rights.
 *   npm run admin -- grant <username>       (development, reads .env)
 *   node dist/admin.mjs revoke <username>    (production build, e.g. inside the Docker container)
 */
async function main() {
  const [command, username] = process.argv.slice(2);
  if ((command !== "grant" && command !== "revoke") || !username) {
    console.error("Usage: admin <grant|revoke> <username>");
    return 2;
  }
  const found = await setAdminByUsername(username, command === "grant");
  if (!found) {
    console.error(`No user named "${username}".`);
    return 1;
  }
  console.log(command === "grant" ? `${username} is now a moderator.` : `${username} is no longer a moderator.`);
  return 0;
}

main()
  .then((code) => (process.exitCode = code))
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
