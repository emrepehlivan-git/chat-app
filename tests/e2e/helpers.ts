import { randomUUID } from "node:crypto";
import { type Browser, expect, type Page } from "@playwright/test";
import pg from "pg";
import { t } from "@/lib/i18n";
import { E2E_DATABASE_URL } from "../../playwright.config";

export const PASSWORD = "correct horse battery staple";

export type TestUser = { page: Page; username: string; displayName: string; password: string };

/** A fresh browser context per person, each from its own address (the server trusts X-Forwarded-For here). */
export async function newDevice(browser: Browser) {
  const octet = () => Math.floor(Math.random() * 250) + 1;
  const context = await browser.newContext({ extraHTTPHeaders: { "x-forwarded-for": `10.${octet()}.${octet()}.${octet()}` } });
  return context.newPage();
}

export async function signUp(browser: Browser, name: string): Promise<TestUser> {
  const page = await newDevice(browser);
  const username = `${name.toLowerCase()}_${randomUUID().slice(0, 8)}`;
  await page.goto("/register");
  await page.getByLabel(t.auth.displayName).fill(name);
  await page.getByLabel(t.auth.username).fill(username);
  await page.getByLabel(t.auth.password).fill(PASSWORD);
  await page.getByRole("button", { name: t.auth.register.submit }).click();
  await expect(page.getByRole("button", { name: t.sidebar.newChat })).toBeVisible();
  return { page, username, displayName: name, password: PASSWORD };
}

export async function signIn(page: Page, username: string, password: string) {
  await page.goto("/login");
  await page.getByLabel(t.auth.username).fill(username);
  await page.getByLabel(t.auth.password).fill(password);
  await page.getByRole("button", { name: t.auth.login.submit }).click();
}

export async function startChat(page: Page, other: TestUser) {
  await page.getByRole("button", { name: t.sidebar.newChat }).click();
  await page.getByPlaceholder(t.newChat.searchPlaceholder).fill(other.username);
  await page.getByText(`@${other.username}`).click();
  await page.getByRole("dialog").getByRole("button", { name: t.newChat.start, exact: true }).click();
  await expect(page.getByRole("textbox", { name: t.composer.message, exact: true })).toBeVisible();
}

export async function sendText(page: Page, text: string) {
  await page.getByRole("textbox", { name: t.composer.message, exact: true }).fill(text);
  await page.getByRole("button", { name: t.composer.send, exact: true }).click();
}

export async function openChatWith(page: Page, other: TestUser) {
  await page.getByRole("complementary", { name: t.sidebar.label }).getByText(other.displayName).first().click();
  await expect(page.getByRole("textbox", { name: t.composer.message, exact: true })).toBeVisible();
}

/** Direct database access for setup that has no UI (granting moderator rights, looking up ids). */
export async function query<T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) {
  const client = new pg.Client({ connectionString: E2E_DATABASE_URL });
  await client.connect();
  try {
    return (await client.query<T>(sql, params)).rows;
  } finally {
    await client.end();
  }
}

export const userId = async (username: string) =>
  (await query<{ id: string }>("select id from users where username = $1", [username]))[0].id;
