import { createHmac, randomBytes } from "node:crypto";
import { symmetricEncrypt } from "better-auth/crypto";
import type { Page } from "@playwright/test";
import { baseUrl, compose } from "../integration/stack";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

/** RFC 6238 with the authenticator defaults, over the secret as Better Auth stores it. */
function totp(secret: string, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const offset = mac[mac.length - 1]! & 15;
  const value = mac.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

/** Makes the account the owner of the workspace, with an authenticator app whose codes it returns. */
async function ownerWithTotp(userId: string, workspaceId: string) {
  const key = compose([
    "exec",
    "-T",
    "app",
    "printenv",
    "BETTER_AUTH_SECRET",
  ]).trim();
  const secret = randomBytes(20).toString("hex");
  const encrypt = (data: string) => symmetricEncrypt({ key, data });
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('${await encrypt(secret)}', '${await encrypt("[]")}', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner') WHERE workspace_id = '${workspaceId}' AND user_id = '${userId}';`);
  const step = () => Math.floor(Date.now() / 30_000);
  return {
    /** A code counts once, so the memory of used ones is cleared first. */
    right() {
      sql(
        `UPDATE app.auth_two_factor SET last_used_step = NULL WHERE user_id = '${userId}';`,
      );
      return totp(secret, step());
    },
    wrong() {
      const valid = [-1, 0, 1, 2].map((by) => totp(secret, step() + by));
      return ["000000", "111111", "222222", "333333", "444444"].find(
        (code) => !valid.includes(code),
      )!;
    },
  };
}

/** Opens the question in the general settings and returns it. */
async function askToDelete(
  page: Page,
  workspace: { id: string; name: string },
  byKeyboard: boolean,
) {
  await page.goto(`/workspaces/${workspace.id}/einstellungen`);
  const opener = page
    .getByRole("main")
    .getByRole("button", { name: "Löschen", exact: true });
  await hydrated(opener);
  const sheet = page.getByRole("dialog", {
    name: `Workspace „${workspace.name}“ löschen?`,
  });
  await opener.focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
  if (byKeyboard) await page.keyboard.press("Enter");
  else await opener.click();
  return sheet;
}

/** Takes the workspace back from the switcher of the sidebar, or of the phone. */
async function restoreFromSwitcher(
  page: Page,
  name: string,
  width: number,
  byKeyboard: boolean,
) {
  if (width < 768) {
    const more = page.getByRole("button", { name: /^Mehr/ });
    await hydrated(more);
    await more.click();
    const row = page
      .getByRole("dialog", { name: "Mehr" })
      .getByRole("listitem")
      .filter({ hasText: name });
    await expect(row).toContainText(/noch \d+ Tage/);
    await row.getByRole("button", { name: `Zurückholen: ${name}` }).click();
  } else {
    // Its name is that of the shown workspace, so it is found by its place.
    const switcher = page
      .getByRole("group", { name: "Seitenleiste" })
      .locator('[aria-haspopup="menu"]')
      .first();
    await hydrated(switcher);
    const item = page.getByRole("menuitem", { name: new RegExp(name) });
    if (byKeyboard) {
      await switcher.focus();
      await page.keyboard.press("Enter");
      await expect(item).toBeVisible();
      // The menu takes the focus a moment after it is shown.
      await expect(page.getByRole("menu").locator(":focus")).toHaveCount(1);
      // The deleted ones come last.
      await page.keyboard.press("End");
      await expect(item).toBeFocused();
      await expect(item).toContainText(/noch \d+ Tage/);
      await page.keyboard.press("Enter");
    } else {
      await switcher.click();
      await expect(item).toContainText(/noch \d+ Tage/);
      await item.click();
    }
  }
  const question = page.getByRole("dialog", {
    name: `„${name}“ zurückholen?`,
  });
  await expect(question).toContainText("öffentliche Links gelten wieder");
  const confirm = question.getByRole("button", { name: "Zurückholen" });
  if (byKeyboard) {
    await confirm.focus();
    await page.keyboard.press("Enter");
  } else await confirm.click();
}

for (const width of [375, 1280]) {
  // The wide run takes the keyboard alone.
  const byKeyboard = width === 1280;
  test(`deletes a workspace and takes it back at ${width} pixels`, async ({
    browser,
    page,
    member,
    colleague,
  }) => {
    const { workspace, project } = member;
    const size = { width, height: 800 };
    const next = member.addWorkspace();
    const codes = await ownerWithTotp(member.userId, workspace.id);
    const title = `Aufgabe ${workspace.name}`;
    member.addTask(title);

    const context = await browser.newContext({
      baseURL: baseUrl,
      viewport: size,
    });
    await colleague.signIn(context);
    const other = await context.newPage();
    await other.goto(project.path);
    await expect(other.getByRole("link", { name: title })).toBeVisible();

    await page.setViewportSize(size);
    await member.signIn();
    const sheet = await askToDelete(page, workspace, byKeyboard);
    const name = sheet.getByRole("textbox", { name: /zur Bestätigung/ });
    const code = sheet.getByRole("textbox", {
      name: "Code aus der Authenticator-App",
    });
    const send = sheet.getByRole("button", { name: "Workspace löschen" });
    await expect(sheet.getByRole("link", { name: "Zum Export" })).toBeVisible();
    await expect(send).toBeDisabled();
    await name.fill("Falsch");
    await expect(send).toBeDisabled();
    await code.fill(codes.right());
    await code.press("Enter");
    await expect(sheet.getByRole("alert")).toContainText(
      "Der Name stimmt nicht",
    );
    await expect(name).toBeFocused();
    await expect(code).toHaveValue("");

    await name.fill(workspace.name);
    await code.fill(codes.wrong());
    await code.press("Enter");
    await expect(sheet.getByRole("alert")).toContainText(
      "Der Code stimmt nicht",
    );
    await expect(name).toHaveValue(workspace.name);
    await expect(code).toHaveValue("");

    await code.fill(codes.right());
    if (byKeyboard) await code.press("Enter");
    else await send.click();
    await expect(page).toHaveURL(
      new RegExp(`/workspaces/${next.id}/projekte$`),
    );
    await expect(
      other.getByRole("heading", { name: "Nicht mehr verfügbar" }),
    ).toBeVisible();

    await restoreFromSwitcher(page, workspace.name, width, byKeyboard);
    await expect(page).toHaveURL(
      new RegExp(`/workspaces/${workspace.id}/projekte$`),
    );
    if (width >= 768) {
      await expect(
        page
          .getByRole("group", { name: "Seitenleiste" })
          .locator('[aria-haspopup="menu"]')
          .first(),
      ).toContainText(workspace.name);
    }
    await goTo(other, project.path);
    await expect(other.getByRole("link", { name: title })).toBeVisible();
    await context.close();
  });
}

test("leads out of the only workspace of an account and back", async ({
  page,
  member,
}) => {
  const { workspace } = member;
  const codes = await ownerWithTotp(member.userId, workspace.id);
  await page.setViewportSize({ width: 375, height: 800 });
  await member.signIn();
  const sheet = await askToDelete(page, workspace, false);
  await sheet
    .getByRole("textbox", { name: /zur Bestätigung/ })
    .fill(workspace.name);
  await sheet
    .getByRole("textbox", { name: "Code aus der Authenticator-App" })
    .fill(codes.right());
  await sheet.getByRole("button", { name: "Workspace löschen" }).click();

  await expect(
    page.getByRole("heading", { name: "Noch kein Workspace" }),
  ).toBeVisible();
  const restore = page
    .getByRole("main")
    .getByRole("button", { name: `Zurückholen: ${workspace.name}` });
  await hydrated(restore);
  await restore.click();
  await page
    .getByRole("dialog", { name: `„${workspace.name}“ zurückholen?` })
    .getByRole("button", { name: "Zurückholen" })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/workspaces/${workspace.id}/projekte$`),
  );
});
