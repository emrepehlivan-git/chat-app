import { expect, test } from "@playwright/test";
import { t } from "@/lib/i18n";
import { query, signIn, signUp, userId } from "./helpers";

test("a moderator reviews a report, bans the reported account and resolves the report", async ({ browser }) => {
  const mallory = await signUp(browser, "Mallory");
  const victim = await signUp(browser, "Victim");
  const moderator = await signUp(browser, "Moderator");
  const malloryId = await userId(mallory.username);
  // The database outlives a run, so the note must identify this run's report.
  const note = `Keeps sending threats ${Date.now()}`;

  const report = await victim.page.request.post("/api/reports", {
    data: { userId: malloryId, reason: "harassment", note, block: false },
  });
  expect(report.status()).toBe(201);

  // Ordinary users do not even learn the page exists.
  expect((await victim.page.goto("/admin"))?.status()).toBe(404);
  expect((await victim.page.request.get("/api/admin/reports")).status()).toBe(404);

  await query("update users set is_admin = true where username = $1", [moderator.username]);
  await moderator.page.goto("/chat");
  await moderator.page.getByRole("button", { name: t.sidebar.settings }).click();
  await moderator.page.getByRole("link", { name: t.settings.admin.open }).click();

  const card = moderator.page.getByTestId("admin-report").filter({ hasText: note });
  await expect(card).toContainText(t.report.reasons.harassment);
  await expect(card).toContainText(`@${mallory.username}`);

  await card.getByRole("button", { name: t.admin.ban }).click();
  await moderator.page.getByRole("dialog").getByRole("button", { name: t.admin.ban }).click();
  await expect(card).toContainText(t.admin.banned);

  // The banned account is signed out and cannot sign back in.
  await mallory.page.reload();
  await expect(mallory.page).toHaveURL(/\/login/);
  await signIn(mallory.page, mallory.username, mallory.password);
  await expect(mallory.page.locator(".form-error")).toHaveText(t.errors.account.banned);

  await card.getByRole("button", { name: t.admin.resolve }).click();
  await expect(card).toHaveCount(0);
  await moderator.page.getByRole("tab", { name: t.admin.tabs.resolved }).click();
  await expect(
    moderator.page.getByTestId("admin-report").filter({ hasText: note }),
  ).toContainText(moderator.username);

  // Moderators cannot act on each other.
  const self = await moderator.page.request.patch(`/api/admin/users/${await userId(moderator.username)}`, {
    data: { banned: true },
  });
  expect(self.status()).toBe(400);
});
