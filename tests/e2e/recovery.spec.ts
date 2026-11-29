import { expect, test } from "@playwright/test";
import { t } from "@/lib/i18n";
import { newDevice, openChatWith, sendText, signIn, signUp, startChat } from "./helpers";

test("a recovery code resets a forgotten password and old messages still open on a new device", async ({ browser }) => {
  const alice = await signUp(browser, "Alice");
  const bob = await signUp(browser, "Bob");
  await startChat(bob.page, alice);
  await sendText(bob.page, "Message from before the reset");
  await expect(bob.page.getByText("Message from before the reset")).toBeVisible();

  // Alice creates a recovery code in Settings.
  await alice.page.getByRole("button", { name: t.sidebar.settings }).click();
  await alice.page.getByRole("button", { name: t.settings.recovery.create }).click();
  await alice.page.getByLabel(t.settings.recovery.password).fill(alice.password);
  await alice.page.getByRole("button", { name: t.settings.recovery.generate }).click();
  const code = (await alice.page.getByTestId("recovery-code").textContent())!.trim();
  expect(code).toMatch(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/);
  await alice.page.getByRole("button", { name: t.settings.recovery.done }).click();
  await expect(alice.page.getByRole("button", { name: t.settings.recovery.regenerate })).toBeVisible();

  // On a new device she has forgotten the password.
  const device = await newDevice(browser);
  await device.goto("/login");
  await device.getByRole("link", { name: t.auth.forgot }).click();
  // The sign-in form has a username field too; wait until the recovery page has replaced it.
  await expect(device.getByRole("heading", { name: t.recover.title })).toBeVisible();
  await device.getByLabel(t.recover.username).fill(alice.username);
  await device.getByLabel(t.recover.code).fill(code.toLowerCase().replace(/-/g, " "));
  await device.getByLabel(t.recover.newPassword, { exact: true }).fill("a brand new password");
  await device.getByLabel(t.recover.confirmPassword).fill("a brand new password");
  await device.getByRole("button", { name: t.recover.submit }).click();

  await expect(device.getByRole("button", { name: t.sidebar.newChat })).toBeVisible();
  await openChatWith(device, bob);
  await expect(device.getByText("Message from before the reset")).toBeVisible();

  // The old device was signed out, the old password is gone and the code is used up.
  await alice.page.reload();
  await expect(alice.page).toHaveURL(/\/login/);
  await signIn(alice.page, alice.username, alice.password);
  await expect(alice.page.locator(".form-error")).toHaveText(t.errors.account.loginFailed);

  const reuse = await device.request.post("/api/recovery/challenge", {
    data: { username: alice.username, verifier: "A".repeat(43) + "=" },
  });
  expect(reuse.status()).toBe(400);
});

test("a wrong recovery code is refused", async ({ browser }) => {
  const alice = await signUp(browser, "Alice");
  const device = await newDevice(browser);
  await device.goto("/recover");
  await device.getByLabel(t.recover.username).fill(alice.username);
  await device.getByLabel(t.recover.code).fill("0000-0000-0000-0000-0000-0000-0000-0000");
  await device.getByLabel(t.recover.newPassword, { exact: true }).fill("another password");
  await device.getByLabel(t.recover.confirmPassword).fill("another password");
  await device.getByRole("button", { name: t.recover.submit }).click();
  await expect(device.locator(".form-error")).toHaveText(t.errors.recovery.failed);
});
