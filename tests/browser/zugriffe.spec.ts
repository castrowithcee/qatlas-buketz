import type { Page } from "@playwright/test";
import { expect, hydrated, sql, test } from "./fixtures";

const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

for (const width of [375, 1280]) {
  test(`shows who has access with the keyboard at ${width} pixels`, async ({
    page,
    member,
    colleague,
  }) => {
    const { id } = member.workspace;
    sql(`UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.workspace_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')
 WHERE workspace_id = '${id}' AND user_id = '${member.userId}';`);
    colleague.becomeGuest();
    await page.setViewportSize({ width, height: 800 });
    await member.signIn();

    // From the list of the members to the access of one.
    await page.goto(`/workspaces/${id}/mitglieder`);
    const actions = page.getByRole("button", {
      name: `Aktionen für ${colleague.name}`,
    });
    await hydrated(actions);
    await actions.press("Enter");
    await page
      .getByRole("menuitem", { name: "Zugriffe zeigen" })
      .press("Enter");
    await expect(page).toHaveURL(new RegExp(`person=${colleague.userId}`));
    const person = page.getByRole("button", {
      name: new RegExp(colleague.name),
    });
    await expect(person).toHaveAttribute("aria-expanded", "true");
    await expect(
      page.getByRole("list", { name: "Zugriff je Ort" }),
    ).toContainText(member.project.name);
    await noOverflow(page);

    // Closing and opening again moves the person into and out of the address.
    await hydrated(person);
    await person.press("Enter");
    await expect(page).not.toHaveURL(/person=/);
    await person.press("Enter");
    await expect(page).toHaveURL(new RegExp(`person=${colleague.userId}`));

    const show = page.getByRole("navigation", { name: "Zeigen" });
    await show.getByRole("link", { name: /^Orte/ }).press("Enter");
    await expect(page).toHaveURL(/sicht=orte/);
    const place = page.getByRole("button", {
      name: new RegExp(member.project.name),
    });
    await hydrated(place);
    await place.press("Enter");
    await expect(
      page.getByRole("list", { name: "Zugriff je Person" }),
    ).toContainText(colleague.name);
    await expect(
      page.getByRole("link", { name: "Zugriff ändern" }),
    ).toHaveAttribute("href", /\/einstellungen\/personen$/);

    const search = page.getByRole("searchbox", { name: "Ort suchen" });
    await search.fill("gibt es nicht");
    await expect(page).toHaveURL(/suche=/);
    await expect(
      page.getByRole("heading", { name: "Nichts gefunden" }),
    ).toBeVisible();

    await show.getByRole("link", { name: /^Externe/ }).press("Enter");
    await expect(person).toBeVisible();
    await show.getByRole("link", { name: /^Öffentliche Links/ }).press("Enter");
    await expect(
      page.getByRole("link", { name: "Freigaben verwalten" }),
    ).toBeVisible();

    await page.goto(`/workspaces/${id}/zugriffe?person=${colleague.userId}`);
    await page.addStyleTag({ content: ":root { font-size: 200% }" });
    await expect(
      page.getByRole("list", { name: "Zugriff je Ort" }),
    ).toBeVisible();
    await noOverflow(page);
  });
}

test("hides the access from an ordinary member", async ({ page, member }) => {
  await member.signIn();
  const response = await page.goto(
    `/workspaces/${member.workspace.id}/zugriffe`,
  );
  expect(response?.status()).toBe(404);
});
