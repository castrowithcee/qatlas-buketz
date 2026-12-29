import { listOf, personIn, typePerson } from "./choose-option";
import { expect, hydrated, reload, sql, test } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

for (const { screen, size } of SCREENS) {
  test(`assigns a task by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    const address = member.addTask(`Zuweisen ${member.workspace.name}`);
    await member.signIn();
    await page.goto(address);
    const main = page.getByRole("main");
    const add = main.getByRole("button", { name: "Angabe", exact: true });
    await hydrated(add);
    await add.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Zuständig" }).focus();
    await page.keyboard.press("Enter");
    const person = main.getByTitle("Zuständig ändern");
    const list = await listOf(person);
    await expect(list.getByRole("searchbox")).toBeFocused();
    await expect(list.getByRole("option").first()).toHaveText("Leer");
    // Without a text the own account comes first.
    await expect(
      personIn(list, "Browser").or(personIn(list, colleague.name)),
    ).toHaveCount(2);
    await expect(list.getByRole("option").nth(1)).toContainText("Browser");
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(person).toBeFocused();

    await typePerson(person, colleague.name);
    await expect(saveMark(main).first()).toBeAttached();
    await reload(page);
    await expect(person).toContainText(colleague.name);

    // Those chosen last come right after the own account.
    await hydrated(person);
    await person.click();
    await listOf(person);
    await expect(list.getByRole("group", { name: "Zuletzt" })).toContainText(
      colleague.name,
    );
    await page.keyboard.press("Escape");
  });

  test(`assigns and filters in a view by keyboard, on ${screen}`, async ({
    page,
    member,
    colleague,
  }) => {
    await page.setViewportSize(size);
    const title = `Menü ${member.workspace.name}`;
    const other = `Andere ${member.workspace.name}`;
    member.addTask(title);
    member.addTask(other);
    await member.signIn();
    await page.goto(member.project.path);
    const actions = page.getByRole("button", {
      name: `Aktionen für ${title}`,
    });
    await hydrated(actions);
    await actions.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const search = page.getByRole("searchbox", {
      name: `Zuständig für ${title} durchsuchen`,
    });
    await expect(search).toBeFocused();
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(search).toBeHidden();
    await expect(actions).toBeFocused();
    const main = page.getByRole("main");
    const assigned = main.getByTitle(`Zuständig: ${colleague.name}`);
    await expect(assigned).toBeAttached();

    const filter = page.getByRole("button", { name: /^Filter\s*\d*$/ }).first();
    await filter.focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Zuständig" }).focus();
    await page.keyboard.press("Enter");
    const byPerson = page.getByRole("searchbox", {
      name: "Filter: Zuständig durchsuchen",
    });
    await expect(byPerson).toBeFocused();
    await page.keyboard.type(colleague.name.slice(0, 4));
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("menuitemcheckbox", { name: colleague.name }),
    ).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
    await expect(main.getByRole("link", { name: other })).toHaveCount(0);
    await expect(main.getByRole("link", { name: title })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: `Filter Zuständig: ${colleague.name} entfernen`,
      }),
    ).toBeVisible();
  });
}

test("filters by somebody whose account is locked", async ({
  page,
  member,
  colleague,
}) => {
  const title = `Verwaist ${member.workspace.name}`;
  member.addTask(title);
  member.addTask(`Andere ${member.workspace.name}`);
  sql(`UPDATE app.task SET assignee_id = '${colleague.userId}' WHERE workspace_id = '${member.workspace.id}' AND title = '${title}';
UPDATE app.auth_user SET locked_at = now() WHERE id = '${colleague.userId}';`);
  await member.signIn();
  await page.goto(`${member.project.path}?zustaendig=${colleague.userId}`);
  const main = page.getByRole("main");
  await expect(main.getByRole("link", { name: title })).toBeVisible();
  await expect(main.getByRole("link", { name: /^Andere/ })).toHaveCount(0);

  // In the task the person stays readable, and nobody else gets a task of theirs.
  await main.getByRole("link", { name: title }).click();
  const person = page
    .getByRole("dialog", { name: "Aufgabe", exact: true })
    .getByTitle("Zuständig ändern");
  await expect(person).toContainText(colleague.name);
  await hydrated(person);
  await person.click();
  const list = await listOf(person);
  await expect(personIn(list, colleague.name)).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await list.getByRole("searchbox").fill(colleague.name);
  await expect(list.getByText("Nichts gefunden")).toBeVisible();
});
