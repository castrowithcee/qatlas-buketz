import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { addPerson, listOf, personIn, typeOption } from "./choose-option";
import { expect, hydrated, reload, sql, test, type Member } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

const roleOf = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** More members of the workspace, the first of whom are in a group. */
async function withPeople(
  { workspace }: Member,
  names: string[],
  group: { name: string; size: number },
  work: () => Promise<void>,
) {
  const ids = names.map(() => randomUUID());
  const groupId = randomUUID();
  sql(`INSERT INTO app.auth_user (id, name, email, email_verified) VALUES ${ids.map((id, n) => `('${id}', '${names[n]}', '${id}@qatlas-one.test', true)`).join(",")};
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ${ids.map((id) => `('${workspace.id}', '${id}', ${roleOf("member")})`).join(",")};
INSERT INTO app.account_group (id, workspace_id, name) VALUES ('${groupId}', '${workspace.id}', '${group.name}');
INSERT INTO app.account_group_member (group_id, workspace_id, user_id) VALUES ${ids
    .slice(0, group.size)
    .map((id) => `('${groupId}', '${workspace.id}', '${id}')`)
    .join(",")};`);
  try {
    await work();
  } finally {
    sql(
      `DELETE FROM app.auth_user WHERE id IN (${ids.map((id) => `'${id}'`).join(",")});`,
    );
  }
}

for (const { screen, size } of SCREENS) {
  test(`searches and filters the members by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    sql(`UPDATE app.workspace_member SET role_id = ${roleOf("owner")} WHERE workspace_id = '${member.workspace.id}' AND user_id = '${member.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';`);
    const names = [
      "Jörg Zwirner",
      "Zoe Lang",
      ...Array.from({ length: 12 }, (_, n) => `Person ${n + 1}`),
    ];
    await withPeople(member, names, { name: "Halle 3", size: 2 }, async () => {
      await member.signIn();
      const path = `/workspaces/${member.workspace.id}/mitglieder`;
      await page.goto(path);
      const search = page.getByRole("searchbox", {
        name: "Mitglieder durchsuchen",
      });
      await expect(search).toHaveAttribute(
        "placeholder",
        "16 Mitglieder durchsuchen",
      );
      await hydrated(search);
      const rows = page
        .getByRole("table", { name: "Mitglieder" })
        .getByRole("row")
        .filter({ has: page.getByRole("button", { name: /^Aktionen für/ }) });
      await expect(rows).toHaveCount(16);
      const byRole = page.getByRole("combobox", { name: "Nach Rolle filtern" });
      expect((await byRole.boundingBox())!.width).toBeGreaterThan(120);

      await search.focus();
      await page.keyboard.type("joerg");
      await expect(page.getByText("1 Treffer")).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${path}\\?suche=joerg$`));
      await expect(search).toBeFocused();
      await expect(rows).toHaveCount(1);
      await expect(rows).toContainText("Jörg Zwirner");
      await expect(
        rows.getByText(/Halle 3/).filter({ visible: true }),
      ).toHaveCount(1);
      expect(await overflow(page)).toBeLessThanOrEqual(0);

      await typeOption(
        page.getByRole("combobox", { name: "Rolle von Jörg Zwirner" }),
        "Admin",
      );
      await expect(saveMark(page)).toHaveCount(1);
      // The search stands in the address and outlives all of that.
      await reload(page);
      await expect(search).toHaveValue("joerg");
      await expect(rows).toHaveCount(1);
      await expect(
        page.getByRole("combobox", { name: "Rolle von Jörg Zwirner" }),
      ).toHaveText("Admin");

      await hydrated(search);
      await search.focus();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.press("Delete");
      await expect(rows).toHaveCount(16);
      await typeOption(
        page.getByRole("combobox", { name: "Nach Rolle filtern" }),
        "Admin",
      );
      await expect(page.getByText("1 Treffer")).toBeVisible();
      await expect(rows).toContainText("Jörg Zwirner");
      await typeOption(
        page.getByRole("combobox", { name: "Nach Rolle filtern" }),
        "Alle Rollen",
      );
      await expect(rows).toHaveCount(16);
      await typeOption(
        page.getByRole("combobox", { name: "Nach Gruppe filtern" }),
        "Halle 3",
      );
      await expect(page.getByText("2 Treffer")).toBeVisible();
      await expect(rows).toHaveCount(2);
      await search.focus();
      await page.keyboard.type("Kollegin");
      await expect(page.getByText("Niemand gefunden.")).toBeVisible();
      await expect(page.getByText(colleague.name)).toHaveCount(0);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  });

  test(`gives somebody access to a project by the name, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    sql(
      `UPDATE app.project_member SET role_id = ${roleOf("project_manager")} WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`,
    );
    const names = ["Mara Vogt", "Mara Vogt"];
    await withPeople(member, names, { name: "Einkauf", size: 1 }, async () => {
      await member.signIn();
      await page.goto(`${member.project.path}/einstellungen/personen`);
      const add = page.getByRole("button", {
        name: "Person oder Gruppe hinzufügen",
      });
      await hydrated(add);
      await add.click();
      const list = await listOf(add);
      await list.getByRole("searchbox").fill("vogt");
      // Two of the same name, told apart by the group. Nobody learns an address here.
      await expect(personIn(list, "Mara Vogt")).toHaveCount(2);
      await expect(list.getByText("Einkauf", { exact: true })).toHaveCount(1);
      await expect(list.getByText("@qatlas-one.test")).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(add).toBeFocused();

      await addPerson(add, "mara eink");
      await expect(
        page.getByText("Mara Vogt (Einkauf) erhält Zugriff."),
      ).toBeVisible();
      const access = page.getByRole("list", { name: "Zugriff" });
      await expect(access).not.toContainText("Mara Vogt");
      await page
        .getByRole("button", { name: "Zugriff bestätigen" })
        .press("Enter");
      await expect(page.getByText("Person hinzugefügt.")).toBeVisible();
      await expect(
        access.getByRole("listitem").filter({ hasText: "Mara Vogt" }),
      ).toHaveCount(1);
      expect(await overflow(page)).toBeLessThanOrEqual(0);
    });
  });
}
