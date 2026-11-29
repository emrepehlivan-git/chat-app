import { defineConfig, devices } from "@playwright/test";

/**
 * Browser tests against a production build (the dev server's file watcher reloads pages while tests
 * write their output) and a separate database (chat_e2e by default, created on start).
 * The server trusts X-Forwarded-For here so every test user can come from its own address and the
 * per-IP sign-up limit does not get in the way. Run with: npm run test:e2e
 */
const PORT = Number(process.env.E2E_PORT ?? 3100);
export const E2E_DATABASE_URL = process.env.E2E_DATABASE_URL ?? "postgres://chat:chat@127.0.0.1:5432/chat_e2e";

export default defineConfig({
  testDir: "tests/e2e",
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  retries: 0,
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node tests/e2e/prepare-db.mjs && npm run build && npm start",
    url: `http://localhost:${PORT}/api/health`,
    timeout: 600_000,
    reuseExistingServer: false,
    stdout: "ignore",
    stderr: "pipe",
    env: {
      PORT: String(PORT),
      DATABASE_URL: E2E_DATABASE_URL,
      BETTER_AUTH_URL: `http://localhost:${PORT}`,
      BETTER_AUTH_SECRET: "e2e-only-secret-not-for-production-use",
      TRUST_PROXY: "true",
      COOKIE_SECURE: "false",
      UPLOAD_DIR: "data/e2e-uploads",
      REDIS_URL: process.env.E2E_REDIS_URL ?? "",
      VAPID_PUBLIC_KEY: "",
      VAPID_PRIVATE_KEY: "",
      LOG_LEVEL: "warn",
    },
  },
});
