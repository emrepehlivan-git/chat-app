import { expect, test } from "@playwright/test";
import { t } from "@/lib/i18n";
import { openChatWith, query, sendText, signUp, startChat } from "./helpers";

test("two people exchange an end-to-end encrypted message and a file", async ({ browser }) => {
  const alice = await signUp(browser, "Alice");
  const bob = await signUp(browser, "Bob");

  await startChat(alice.page, bob);
  await sendText(alice.page, "Hello Bob, this is encrypted");
  await expect(alice.page.getByText("Hello Bob, this is encrypted")).toBeVisible();

  await openChatWith(bob.page, alice);
  await expect(bob.page.getByText("Hello Bob, this is encrypted")).toBeVisible();

  await alice.page.locator('input[type="file"]').setInputFiles({
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("meeting notes"),
  });
  await alice.page.getByRole("button", { name: t.composer.send, exact: true }).click();
  await expect(bob.page.getByRole("button", { name: t.attachments.download("notes.txt") })).toBeVisible();

  await sendText(bob.page, "Got it");
  await expect(alice.page.getByRole("log").getByText("Got it")).toBeVisible();
});

test("the server stores only ciphertext", async ({ browser }) => {
  const alice = await signUp(browser, "Alice");
  const bob = await signUp(browser, "Bob");
  await startChat(alice.page, bob);
  const secret = `secret-${Date.now()}`;
  await sendText(alice.page, secret);
  await expect(alice.page.getByText(secret)).toBeVisible();

  const rows = await query<{ hit: boolean }>(
    "select exists(select 1 from messages where body like $1 or envelope::text like $1) as hit",
    [`%${secret}%`],
  );
  expect(rows[0].hit).toBe(false);
});
