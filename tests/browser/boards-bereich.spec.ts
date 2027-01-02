import { randomUUID } from "node:crypto";
import { choosePlace, expect, hydrated, sql, test } from "./fixtures";

test("creates a board among the boards, finds it again and narrows by place", async ({
  page,
  member,
}) => {
  const { workspace, project, userId } = member;
  const teamspace = randomUUID();
  const role = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor')`;
  sql(`INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace.id}', 'Werkstatt');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${teamspace}', '${workspace.id}', 'teamspace', '${userId}', ${role});
INSERT INTO app.board (workspace_id, place_id, name) VALUES ('${workspace.id}', '${project.id}', 'Projektplan');`);
  await member.signIn();
  await page.goto(project.path);
  await page
    .getByRole("navigation", { name: "Bereiche", exact: true })
    .getByRole("link", { name: "Boards", exact: true })
    .click();
  await expect(page).toHaveURL(`/workspaces/${workspace.id}/boards`);

  const create = page
    .getByRole("main")
    .getByRole("button", { name: "Board anlegen", exact: true });
  await hydrated(create);
  await create.click();
  const sheet = page.getByRole("dialog", { name: "Board anlegen" });
  await choosePlace(sheet, "Ort", "Werkstatt");
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(page).toHaveURL(
    new RegExp(`/workspaces/${workspace.id}/boards/[0-9a-f-]{36}$`),
  );
  const field = page.getByRole("textbox", { name: "Name" });
  await expect(field).toBeFocused();
  await field.fill("Skizze");
  await field.press("Enter");
  await expect(page.getByRole("heading", { name: "Skizze" })).toBeVisible();

  await page
    .getByRole("main")
    .getByRole("link", { name: "Boards", exact: true })
    .click();
  const sketch = page.getByRole("main").getByRole("link", { name: "Skizze" });
  const plan = page
    .getByRole("main")
    .getByRole("link", { name: "Projektplan" });
  await expect(sketch).toBeVisible();
  await expect(plan).toBeVisible();
  // The sidebar has them too, with the new name.
  const listed = page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("list", { name: `Boards in ${workspace.name}` })
    .getByRole("link");
  await expect(listed).toHaveText(["Projektplan", "Skizze"]);

  const filter = page.getByRole("button", { name: /Nach Ort filtern/ });
  await hydrated(filter);
  await filter.click();
  await page.getByRole("menuitemcheckbox", { name: "Werkstatt" }).click();
  await expect(plan).toBeHidden();
  await expect(sketch).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByText("Tabelle", { exact: true }).click();
  await expect(page.getByRole("table", { name: "Boards" })).toBeVisible();
  await expect(page).toHaveURL(/darstellung=tabelle/);
  await expect(page).toHaveURL(new RegExp(`ort=${teamspace}`));
  await expect(sketch).toBeVisible();

  await page.setViewportSize({ width: 375, height: 740 });
  await expect(sketch).toBeVisible();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(375);
});
