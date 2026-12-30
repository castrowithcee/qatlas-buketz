import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { listOf } from "./choose-option";
import { enterDate } from "./enter-date";
import { expect, hydrated, reload, sql, test, type Member } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

/** Adds a page to the project of the member and returns its address. */
async function addPage(
  page: Page,
  { project }: Pick<Member, "project">,
  title: string,
) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title, content: "Ein Anfang." },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return `${project.path}/dokumentation/${id}`;
}

/** Lets the member manage the fields of its project. */
const manageProject = ({ project, userId }: Member) =>
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );

const main = (page: Page) => page.getByRole("main");
const add = (page: Page) =>
  main(page).getByRole("button", { name: "Eigenschaft", exact: true });
const line = (page: Page, name: string) =>
  main(page).locator(`[data-property="${name}"]`);
const value = (page: Page, name: string) =>
  line(page, name).locator(`[data-tip="${name} ändern"]`);
const removal = (scope: Page | Locator) =>
  scope.getByRole("button", { name: "Von dieser Seite entfernen" });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );

/** Opens the choice of a custom field below the title. */
async function openFields(page: Page) {
  await hydrated(add(page));
  await add(page).click();
  await page
    .getByRole("menuitem", { name: "Eigenes Feld", exact: true })
    .click();
  const list = page.getByRole("listbox", { name: "Eigenes Feld" });
  await expect(list).toBeVisible();
  const search = page.getByRole("searchbox", {
    name: "Eigenes Feld durchsuchen",
  });
  await expect(search).toBeFocused();
  return { list, search };
}

for (const { screen, size } of SCREENS) {
  test(`adds a field from the page, fills it and empties it, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    manageProject(member);
    await member.signIn();
    await page.goto(await addPage(page, member, "Umbau"));

    const { list, search } = await openFields(page);
    await search.fill("Freigegeben von");
    await list
      .getByRole("option", { name: "Neues Feld „Freigegeben von“" })
      .click();
    const sheet = page.getByRole("dialog", { name: "Neues Feld" });
    await expect(sheet.getByLabel("Name", { exact: true })).toHaveValue(
      "Freigegeben von",
    );
    await expect(
      sheet.getByText("Das Feld gilt nur für dieses Projekt."),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Anlegen" }).click();
    await expect(sheet).toHaveCount(0);

    const input = line(page, "Freigegeben von").getByRole("textbox");
    await expect(input).toBeFocused();
    await input.fill("Miriam Vogt");
    await page.keyboard.press("ControlOrMeta+Enter");
    const shown = value(page, "Freigegeben von");
    await expect(shown).toHaveText("Freigegeben von: Miriam Vogt");
    await expect(shown).toBeFocused();
    await expect(saveMark(line(page, "Freigegeben von"))).toBeAttached();
    expect(await overflow(page)).toBe(0);
    if (screen === "a phone") {
      expect((await shown.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }

    await reload(page);
    await expect(shown).toHaveText("Freigegeben von: Miriam Vogt");
    await hydrated(shown);
    await shown.click();
    await expect(input).toBeFocused();
    if (screen === "a phone") {
      expect(
        (await removal(line(page, "Freigegeben von")).boundingBox())!.height,
      ).toBeGreaterThanOrEqual(44);
    }
    // Leaving it saves as well.
    await input.fill("");
    await main(page).getByRole("heading", { level: 1 }).click();
    await expect(line(page, "Freigegeben von")).toHaveCount(0);
    await reload(page);
    await expect(add(page)).toBeAttached();
    await expect(line(page, "Freigegeben von")).toHaveCount(0);

    // The field itself stays, for other pages.
    const again = await openFields(page);
    await again.search.fill("Freigegeben");
    await expect(
      again.list.getByRole("option", { name: "Freigegeben von" }).first(),
    ).toBeVisible();
  });
}

test("chooses from a field that is there, and shows readers only the value", async ({
  page,
  member,
}) => {
  const { id } = member.workspace;
  const [stand, valid] = [randomUUID(), randomUUID()];
  sql(`INSERT INTO app.field_definition (id, workspace_id, name, type) VALUES
  ('${stand}', '${id}', 'Reifegrad', 'single_select'), ('${valid}', '${id}', 'Gültig ab', 'date');
INSERT INTO app.field_option (workspace_id, definition_id, name, color, position, active) VALUES
  ('${id}', '${stand}', 'Entwurf', 'red', 1, true), ('${id}', '${stand}', 'Geprüft', 'green', 2, true), ('${id}', '${stand}', 'Verworfen', 'gray', 3, false);`);
  await member.signIn();
  await page.goto(await addPage(page, member, "Umbau"));

  // Who does not manage any fields is told who does.
  const { list, search } = await openFields(page);
  await search.fill("Unbekannt");
  await expect(page.getByText(/Neue Felder legen Verwalter/)).toBeVisible();
  await expect(list.getByRole("option", { name: /Neues Feld/ })).toHaveCount(0);
  await search.fill("Reife");
  await list.getByRole("option", { name: "Reifegrad" }).click();

  const options = await listOf(value(page, "Reifegrad"));
  await expect(options.getByRole("option", { name: "Entwurf" })).toBeVisible();
  await expect(options.getByRole("option", { name: "Verworfen" })).toHaveCount(
    0,
  );
  await options.getByRole("option", { name: "Geprüft" }).click();
  await expect(value(page, "Reifegrad")).toHaveText("Reifegrad: Geprüft");
  await expect(value(page, "Reifegrad")).toBeFocused();
  await expect(saveMark(line(page, "Reifegrad"))).toBeAttached();

  const dates = await openFields(page);
  await dates.list.getByRole("option", { name: "Gültig ab" }).click();
  await enterDate(
    line(page, "Gültig ab").getByRole("combobox", { name: "Gültig ab" }),
    "24.2.2031",
  );
  await main(page).getByRole("heading", { level: 1 }).click();
  await expect(value(page, "Gültig ab")).toHaveText("Gültig ab: 24.02.2031");
  await expect(saveMark(line(page, "Gültig ab"))).toBeAttached();

  member.mayEdit(false);
  await reload(page);
  await expect(line(page, "Reifegrad")).toContainText("Geprüft");
  await expect(line(page, "Gültig ab")).toContainText("24.02.2031");
  await expect(
    main(page).locator("[data-property]").getByRole("button"),
  ).toHaveCount(0);
  await expect(add(page)).toHaveCount(0);
});
