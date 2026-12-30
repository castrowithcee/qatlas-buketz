import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

for (const [width, colorScheme] of [
  [375, "dark"],
  [1280, "light"],
] as const) {
  test(`creates a workspace, whose owner chooses what it begins with, at ${width} pixels`, async ({
    page,
    member,
  }) => {
    const name = `Beginn ${randomUUID().slice(0, 8)}`;
    sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.instance_admin (user_id) VALUES ('${member.userId}');`);
    try {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ colorScheme });
      await member.signIn();
      await page.goto("/admin");
      const main = page.getByRole("main");
      const add = main.getByRole("button", { name: "Workspace", exact: true });
      await hydrated(add);
      await add.click();
      const sheet = page.getByRole("dialog", { name: "Workspace anlegen" });
      await expect(sheet.getByRole("radio", { name: /^Leer/ })).toBeChecked();
      await sheet
        .getByRole("textbox", { name: "Name", exact: true })
        .fill(name);
      await sheet
        .getByRole("textbox", { name: "E-Mail des ersten Owners" })
        .fill(member.email);
      await sheet.getByRole("button", { name: "Workspace anlegen" }).click();
      await expect(sheet.getByText(`Workspace ${name} angelegt`)).toBeVisible();

      const id = await page.evaluate(async (name) => {
        const answer = await fetch("/api/v1/workspaces?limit=100");
        const { data } = (await answer.json()) as {
          data: { id: string; name: string }[];
        };
        return data.find((workspace) => workspace.name === name)!.id;
      }, name);
      await goTo(page, `/workspaces/${id}/projekte`);
      const choice = main.getByRole("group", { name: "Womit beginnen?" });
      const preset = choice.getByRole("radio", { name: /^Unternehmen/ });
      await expect(preset).toBeChecked();
      await noOverflow(page);
      const send = main.getByRole("button", { name: "Beginnen" });
      await hydrated(send);

      // With the keyboard alone, and without loading the page again.
      await preset.focus();
      await page.keyboard.press("ArrowUp");
      await expect(choice.getByRole("radio", { name: /^Team/ })).toBeChecked();
      await send.focus();
      await page.keyboard.press("Enter");
      await expect(
        main.getByRole("heading", { name: "Der Workspace wird eingerichtet" }),
      ).toBeVisible();
      await noOverflow(page);
      await expect(
        main.getByRole("link", { name: "Softwareprojekt" }).first(),
      ).toBeVisible({ timeout: 60_000 });
      await expect(choice).toHaveCount(0);
      await noOverflow(page);

      await goTo(page, `/workspaces/${id}/wissen`);
      await expect(
        main.getByRole("link", { name: "Technik" }).first(),
      ).toBeVisible();
    } finally {
      sql(`DELETE FROM app.workspace WHERE name = '${name}';
DELETE FROM app.instance_admin WHERE user_id = '${member.userId}';`);
    }
  });
}
