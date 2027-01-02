import type { Locator, Page } from "@playwright/test";
import { listOf, typeOption } from "./choose-option";
import { expect, hydrated, reload, sql, test } from "./fixtures";
import { saveMark } from "./save-mark";

/** Opens a task of the list as a sheet and returns it. */
async function openSheet(page: Page, projectPath: string, title: string) {
  await page.goto(projectPath);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  return page.getByRole("dialog", { name: "Aufgabe", exact: true });
}

/** The main action of a project, once the view offers its row: before that it opens a sheet. */
async function newTaskInView(page: Page) {
  const add = page.getByRole("link", { name: "Aufgabe", exact: true });
  await expect(add).not.toHaveAttribute("aria-haspopup");
  return add;
}

/** The field for the name of a new task in the list. */
const newName = (page: Page) =>
  page.getByRole("textbox", { name: /^Name der neuen Aufgabe/ });

/** That a value is stored. The description always says it of itself, but is no value of these. */
const saved = (task: Locator) => saveMark(task.locator("[data-control]"));

test("creates a task and changes its title", async ({ page, member }) => {
  await member.signIn();
  await page.goto(member.project.path);
  const title = `Neu ${member.workspace.name}`;
  const changed = `Geändert ${member.workspace.name}`;

  await (await newTaskInView(page)).click();
  await expect(newName(page)).toBeFocused();
  await newName(page).fill(title);
  await newName(page).press("Enter");

  // Pressed as long as a person does: meanwhile the row from the server may take the place of the first one.
  await page.getByRole("link", { name: title }).click({ delay: 500 });
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const edit = sheet.locator('[data-tip="Titel ändern"]');
  await hydrated(edit);
  await edit.click();
  await sheet.getByRole("textbox", { name: "Titel" }).fill(changed);
  await sheet.getByRole("textbox", { name: "Titel" }).press("Enter");
  await expect(saved(sheet)).toBeAttached();

  await reload(page);
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
});

test("adds one task after the other by keyboard and keeps the one the filter leaves out", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const task = (title: string) =>
    page.getByRole("main").getByRole("link", { name: title });
  const add = page.getByRole("link", { name: "Aufgabe", exact: true });
  const begin = async () => {
    await (await newTaskInView(page)).focus();
    await page.keyboard.press("Enter");
    await expect(newName(page)).toBeFocused();
  };
  const titles = ["Erste", "Zweite", "Dritte"].map(
    (one) => `${one} ${member.workspace.name}`,
  );
  await begin();
  // Without waiting for the answers in between.
  for (const title of titles) {
    await page.keyboard.type(title);
    await page.keyboard.press("Enter");
  }
  for (const title of titles) await expect(task(title)).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(newName(page)).toHaveCount(0);
  await expect(add).toBeFocused();
  await reload(page);
  for (const title of titles) await expect(task(title)).toHaveCount(1);

  await page.goto(`${member.project.path}?blockiert=ja`);
  await expect(task(titles[0]!)).toHaveCount(0);
  const other = `Vierte ${member.workspace.name}`;
  await begin();
  await page.keyboard.type(other);
  await page.keyboard.press("Enter");
  await expect(task(other)).toHaveCount(1);
  await expect(newName(page)).toBeFocused();
  await reload(page);
  await expect(page.getByText("Keine passenden Aufgaben.")).toBeVisible();
  await expect(task(other)).toHaveCount(0);
});

test("saves nothing while going through a choice with the keyboard", async ({
  page,
  member,
}) => {
  const title = `Tasten ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const trigger = sheet.locator('[data-tip="Status ändern"]');
  const entry = (name: string) =>
    page.getByRole("listbox", { name: "Status" }).getByRole("option", {
      name,
      exact: true,
    });
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await expect(entry("Offen")).toBeFocused();
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST") posts += 1;
  });
  for (const [key, name] of [
    ["ArrowDown", "In Arbeit"],
    ["ArrowDown", "In Prüfung"],
    ["ArrowUp", "In Arbeit"],
  ] as const) {
    await page.keyboard.press(key);
    await expect(entry(name)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(saved(sheet)).toBeAttached();
  expect(posts).toBe(1);

  await reload(page);
  await expect(
    page.getByRole("main").locator('[data-tip="Status ändern"]'),
  ).toContainText("In Arbeit");
});

test("saves a title on leaving it and takes it back with Escape", async ({
  page,
  member,
}) => {
  const title = `Verlassen ${member.workspace.name}`;
  const changed = `Verlassen neu ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.locator('[data-tip="Titel ändern"]');
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await hydrated(edit);
  await edit.click();
  await input.fill(changed);
  await input.press("Tab");
  await expect(saved(sheet)).toBeAttached();

  await edit.click();
  await input.fill("Doch nicht");
  await input.press("Escape");
  await expect(sheet).toBeVisible();
  await expect(edit).toHaveText(changed);

  await reload(page);
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
});

test("offers both titles when somebody else changed it meanwhile", async ({
  page,
  member,
}) => {
  const title = `Streit ${member.workspace.name}`;
  const theirs = `Von ihr ${member.workspace.name}`;
  const mine = `Von mir ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.locator('[data-tip="Titel ändern"]');
  await hydrated(edit);
  await edit.click();
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await input.fill(mine);
  member.renameTask(title, theirs);
  await input.press("Enter");

  await expect(
    sheet.getByRole("region", { name: "Aktueller Stand" }),
  ).toContainText(theirs);
  await expect(
    sheet.getByRole("region", { name: "Deine Eingabe" }),
  ).toContainText(mine);
  await sheet.getByRole("button", { name: "Deine Eingabe übernehmen" }).click();
  await expect(saved(sheet)).toBeAttached();

  await reload(page);
  await expect(
    page.getByRole("heading", { name: mine, exact: true }),
  ).toBeVisible();
});

test("keeps a title without a connection and sends it after a reload", async ({
  page,
  member,
}) => {
  const title = `Funkloch ${member.workspace.name}`;
  const changed = `Funkloch neu ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const edit = sheet.locator('[data-tip="Titel ändern"]');
  await hydrated(edit);
  await edit.click();
  await page.route("**/*", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  const input = sheet.getByRole("textbox", { name: "Titel" });
  await input.fill(changed);
  await input.press("Enter");
  await expect(
    sheet.getByText(/Der Server hat nicht geantwortet/),
  ).toBeVisible();
  await expect(edit).toHaveText(changed);

  await page.unroute("**/*");
  await reload(page);
  const main = page.getByRole("main");
  await expect(main.locator('[data-tip="Titel ändern"]')).toHaveText(changed);
  const again = main.getByRole("button", { name: "Erneut senden" });
  await hydrated(again);
  await again.click();
  await expect(saved(main)).toBeAttached();

  await reload(page);
  await expect(
    page.getByRole("heading", { name: changed, exact: true }),
  ).toBeVisible();
  await expect(again).toHaveCount(0);
});

test("keeps the menu of the labels open and saves both on a phone", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  const title = `Etiketten ${member.workspace.name}`;
  member.addTask(title);
  member.addLabel("Keller");
  member.addLabel("Dach");
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const add = sheet.getByRole("button", { name: "Angabe", exact: true });
  await hydrated(add);
  await add.click();
  await page.getByRole("menuitem", { name: "Etiketten" }).click();

  const menu = await listOf(sheet.locator('[data-tip="Etiketten ändern"]'));
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => {
      const box = (await menu.boundingBox())!;
      return Math.round(box.y + box.height);
    })
    .toBe(760);
  for (const name of ["Keller", "Dach"]) {
    await menu.getByRole("option", { name, exact: true }).click();
    await expect(menu).toBeVisible();
  }
  await expect(saved(sheet)).toBeAttached();

  await reload(page);
  const line = page.getByRole("main").locator('[data-tip="Etiketten ändern"]');
  await expect(line).toContainText("Keller");
  await expect(line).toContainText("Dach");
  await expect(page.getByText(/noch nicht gespeichert/)).toHaveCount(0);
});

test("keeps what stands below the description in its place while its editor opens", async ({
  page,
  member,
}) => {
  const path = member.addTask("Regal bauen");
  await page.setViewportSize({ width: 1280, height: 800 });
  await member.signIn();
  // The editor asks who is signed in before it opens the text.
  let release = () => {};
  const released = new Promise<void>((done) => (release = done));
  const asked = page.waitForRequest("**/api/auth/get-session*");
  await page.route("**/api/auth/get-session*", async (route) => {
    await released;
    await route.continue();
  });
  await page.goto(path);
  await asked;
  const below = page.getByRole("heading", { name: "Kommentare" });
  const before = await below.boundingBox();
  const editor = page.getByRole("textbox", {
    name: "Beschreibung",
    exact: true,
  });
  await expect(editor).toBeHidden();
  release();
  await expect(editor).toBeVisible();
  expect(await below.boundingBox()).toEqual(before);
});

test("adds a subtask and a file through the one button, by keyboard", async ({
  page,
  member,
}) => {
  const title = `Zusätze ${member.workspace.name}`;
  member.addTask(title);
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const add = sheet.getByRole("button", { name: "Hinzufügen", exact: true });
  const heading = (name: string) => sheet.getByRole("heading", { name });
  await expect(add).toBeVisible();
  await expect(heading("Unteraufgaben")).toHaveCount(0);
  await expect(heading("Anhänge")).toHaveCount(0);

  const entry = (name: string) => page.getByRole("menuitem", { name });
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(entry("Unteraufgabe")).toBeFocused();
  await page.keyboard.press("Enter");
  const field = sheet.getByRole("textbox", { name: "Neue Unteraufgabe" });
  await expect(field).toBeFocused();
  // Left empty, it goes again, and the task stays open.
  await page.keyboard.press("Escape");
  await expect(field).toHaveCount(0);
  await expect(sheet).toBeVisible();
  await expect(add).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(entry("Unteraufgabe")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(field).toBeFocused();
  await page.keyboard.type("Regal");
  await page.keyboard.press("Enter");
  await expect(sheet.getByRole("link", { name: "Regal" })).toBeVisible();
  await expect(heading("Unteraufgaben")).toBeVisible();

  await add.focus();
  await page.keyboard.press("Enter");
  await expect(entry("Unteraufgabe")).toBeFocused();
  await page.keyboard.press("End");
  await expect(entry("Datei")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    sheet.getByRole("button", { name: "Datei hochladen" }),
  ).toBeFocused();
});

for (const width of [375, 1280]) {
  test(`picks and creates an own field and fills both by keyboard at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 800 });
    const title = `Felder ${member.workspace.name}`;
    member.addTask(title);
    member.addField("Notiz");
    sql(
      `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`,
    );
    await member.signIn();
    const sheet = await openSheet(page, member.project.path, title);
    const add = sheet.getByRole("button", { name: "Feld", exact: true });
    const option = (name: string) =>
      sheet.getByRole("option", { name, exact: true });
    const focused = page.locator(":focus");
    await hydrated(add);

    await add.focus();
    await page.keyboard.press("Enter");
    await expect(option("Notiz")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(focused).toHaveAccessibleName("Notiz");
    await page.keyboard.type("Keller");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(saved(sheet)).toBeAttached();

    await add.focus();
    await page.keyboard.press("Enter");
    await expect(option("Neues Feld")).toBeFocused();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Neues Feld" });
    await dialog.getByRole("textbox", { name: "Name" }).fill("Aufwand");
    await typeOption(dialog.getByRole("combobox", { name: "Art" }), "Zahl");
    await dialog.getByRole("button", { name: "Anlegen" }).press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(focused).toHaveAccessibleName("Aufwand");
    await page.keyboard.type("5");
    await page.keyboard.press("Enter");
    await expect(sheet.locator('[data-tip="Aufwand ändern"]')).toContainText(
      "5",
    );
    await expect(saved(sheet).first()).toBeAttached();

    await reload(page);
    const main = page.getByRole("main");
    await expect(main.locator('[data-tip="Notiz ändern"]')).toContainText(
      "Keller",
    );
    await expect(main.locator('[data-tip="Aufwand ändern"]')).toContainText(
      "5",
    );
  });
}

test("creates a choice field with eleven values without a mouse", async ({
  page,
  member,
}) => {
  const title = `Werte ${member.workspace.name}`;
  member.addTask(title);
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${member.project.id}' AND user_id = '${member.userId}';`,
  );
  await member.signIn();
  const sheet = await openSheet(page, member.project.path, title);
  const add = sheet.getByRole("button", { name: "Feld", exact: true });
  await hydrated(add);
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(
    sheet.getByRole("option", { name: "Neues Feld", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Enter");

  const dialog = page.getByRole("dialog", { name: "Neues Feld" });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Area");
  await typeOption(
    dialog.getByRole("combobox", { name: "Art" }),
    "Einfachauswahl",
  );
  await page.keyboard.press("Tab");
  const values = dialog.getByRole("textbox", { name: "Werte", exact: true });
  await expect(values).toBeFocused();
  const areas = "Nord Süd Ost West Mitte Hof Lager Büro Dach Keller Garten";
  for (const area of areas.split(" ")) {
    await page.keyboard.type(area);
    await page.keyboard.press("Enter");
    await expect(values).toHaveValue("");
  }
  await expect(dialog.getByRole("textbox", { name: /^Name von / })).toHaveCount(
    11,
  );
  await dialog.getByRole("button", { name: "Anlegen" }).press("Enter");
  await expect(dialog).toHaveCount(0);

  await expect(page.locator(":focus")).toHaveAccessibleName("Area");
  await page.keyboard.press("Enter");
  for (const area of areas.split(" ")) {
    await expect(
      page.getByRole("option", { name: area, exact: true }),
    ).toBeVisible();
  }
});
