import type { Locator, Page } from "@playwright/test";
import { filesScanned } from "../integration/stack";
import { expect, hydrated, openBeside, test } from "./fixtures";

const tableOf = (page: Page) =>
  page.getByRole("table", { name: "Dateien und Ordner" });
/** The name in its row, which leads to the file or folder. */
const entry = (page: Page, name: string) =>
  tableOf(page).getByRole("link", { name });
const undo = (page: Page) =>
  page.getByRole("button", { name: "Rückgängig", exact: true });

/** Chooses from a menu, with the keyboard: the button in a row shows only below a mouse. */
async function choose(page: Page, trigger: Locator, name: string) {
  await hydrated(trigger);
  await trigger.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name, exact: true }).click();
}
const add = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: "Hinzufügen" });
const menuOf = (page: Page, name: string) =>
  page.getByRole("button", { name: `Aktionen für ${name}`, exact: true });

async function addFolder(page: Page, name: string) {
  await choose(page, add(page), "Ordner anlegen");
  const sheet = page.getByRole("dialog", { name: /anlegen$/ });
  await sheet.getByLabel("Name", { exact: true }).fill(name);
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(sheet).toHaveCount(0);
}

async function upload(page: Page, name: string) {
  const chooser = page.waitForEvent("filechooser");
  await choose(page, add(page), "Datei hochladen");
  await (
    await chooser
  ).setFiles({ name, mimeType: "text/plain", buffer: Buffer.from("Inhalt") });
}

/** Nothing may push the page itself wider than the window. */
const fits = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth,
      ),
    )
    .toBe(true);

const enlarge = (page: Page) =>
  page.evaluate(() => {
    document.documentElement.style.fontSize = "200%";
  });

test("keeps files of a project in folders, from the upload to the trash and back", async ({
  page,
  member,
}) => {
  await member.signIn();
  const path = `${member.project.path}/dateien`;
  await page.goto(path);
  await expect(
    page.getByRole("heading", { name: "Noch keine Dateien" }),
  ).toBeVisible();

  await addFolder(page, "Verträge");
  await entry(page, "Verträge").click();
  await expect(
    page.getByRole("heading", { name: "Verträge", exact: true }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: /leer$/ })).toBeVisible();
  // The head and the tabs of the project stay.
  await expect(
    page
      .getByRole("navigation", { name: "Projektbereiche" })
      .getByRole("link", { name: "Dateien" }),
  ).toHaveAttribute("aria-current", "true");

  await upload(page, "Miete.txt");
  await expect(entry(page, "Miete.txt")).toBeVisible();
  await filesScanned(member.workspace.id);
  await entry(page, "Miete.txt").click();
  await expect(page).toHaveURL(new RegExp(`${path}/[0-9a-f-]{36}$`));
  await expect(
    page.getByRole("heading", { name: "Miete.txt", exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Wird nirgends verwendet.")).toBeVisible();
  await page.goBack();
  await expect(entry(page, "Miete.txt")).toBeVisible();

  await choose(page, menuOf(page, "Miete.txt"), "Umbenennen");
  const field = page.getByRole("textbox", { name: "Name der Datei" });
  await field.fill("Mietvertrag.txt");
  await field.press("Enter");
  await expect(entry(page, "Mietvertrag.txt")).toBeVisible();

  // To the top of the project and back into the folder.
  await choose(page, menuOf(page, "Mietvertrag.txt"), "Verschieben");
  const sheet = page.getByRole("dialog", { name: /verschieben$/ });
  await sheet.getByRole("radio", { name: "Kein Ordner" }).check();
  await sheet.getByRole("button", { name: "Verschieben", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(entry(page, "Mietvertrag.txt")).toHaveCount(0);
  await undo(page).click();
  await expect(entry(page, "Mietvertrag.txt")).toBeVisible();

  await choose(page, menuOf(page, "Mietvertrag.txt"), "Löschen");
  await expect(entry(page, "Mietvertrag.txt")).toHaveCount(0);
  await undo(page).click();
  await expect(entry(page, "Mietvertrag.txt")).toBeVisible();

  // From the trash the way leads back to the file in its place.
  await choose(page, menuOf(page, "Mietvertrag.txt"), "Löschen");
  await expect(undo(page)).toBeVisible();
  const trash = await openBeside(page, "/papierkorb");
  const restore = trash
    .getByRole("list", { name: "Treffer" })
    .getByRole("button", {
      name: "Wiederherstellen: Mietvertrag.txt",
      exact: true,
    });
  await hydrated(restore);
  await restore.click();
  await trash.getByRole("link", { name: "Öffnen", exact: true }).click();
  await expect(trash).toHaveURL(new RegExp(`${path}/[0-9a-f-]{36}$`));
  await expect(
    trash.getByRole("heading", { name: "Mietvertrag.txt", exact: true }),
  ).toBeVisible();
});

const label = (page: Page) => page.locator("[data-drag-label]");

/** Takes a row with the mouse and holds it over the target. */
async function dragOver(page: Page, row: Locator, target: Locator) {
  await hydrated(row);
  await row.scrollIntoViewIfNeeded();
  const middle = async (element: Locator) => {
    const box = (await element.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const from = await middle(row);
  const to = await middle(target);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y + 4, { steps: 8 });
  await page.mouse.move(to.x, to.y, { steps: 2 });
}

/** Holds a file over the element, as from a file manager, and lets go of it. */
async function dropFile(target: Locator, name: string, shown: Locator) {
  const send = (type: "dragover" | "drop") =>
    target.evaluate(
      (node, [kind, file]) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(
          new File(["Inhalt"], file!, { type: "text/plain" }),
        );
        node.dispatchEvent(
          new DragEvent(kind!, {
            bubbles: true,
            cancelable: true,
            dataTransfer,
          }),
        );
      },
      [type, name],
    );
  // The mark goes by itself when nothing follows, so it is asked for again.
  await expect(async () => {
    await send("dragover");
    await expect(shown).toBeVisible({ timeout: 300 });
  }).toPass();
  await send("drop");
}

test("drags files into folders, to other places and from the device", async ({
  page,
  member,
}) => {
  const goal = `Ziel ${member.workspace.name}`;
  member.addProject(goal);
  await member.signIn();
  const path = `${member.project.path}/dateien`;
  await page.goto(path);
  await addFolder(page, "Verträge");
  const folder = entry(page, "Verträge");
  await expect(folder).toBeVisible();

  // From the device: into the list, and onto the row of a folder.
  await dropFile(
    tableOf(page),
    "Oben.txt",
    label(page).filter({ hasText: `Hochladen in „${member.project.name}“` }),
  );
  await expect(entry(page, "Oben.txt")).toBeVisible();
  await dropFile(
    folder,
    "Darin.txt",
    label(page).filter({ hasText: "Hochladen in „Verträge“" }),
  );
  await expect(
    page.getByText("„Darin.txt“ in „Verträge“ hochgeladen."),
  ).toBeVisible();
  await expect(entry(page, "Darin.txt")).toHaveCount(0);
  await filesScanned(member.workspace.id);

  // Escape leaves it where it is, and the release opens nothing.
  await dragOver(page, entry(page, "Oben.txt"), folder);
  await expect(label(page)).toHaveText("In „Verträge“ ablegen");
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(label(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${path}$`));

  await dragOver(page, entry(page, "Oben.txt"), folder);
  await expect(label(page)).toHaveText("In „Verträge“ ablegen");
  await page.mouse.up();
  await expect(entry(page, "Oben.txt")).toHaveCount(0);
  await folder.click();
  await expect(entry(page, "Oben.txt")).toBeVisible();
  await expect(entry(page, "Darin.txt")).toBeVisible();

  // Up the path, and to another project where the same people see it.
  await dragOver(
    page,
    entry(page, "Darin.txt"),
    page
      .getByRole("navigation", { name: "Pfad" })
      .getByRole("link", { name: "Dateien" }),
  );
  await page.mouse.up();
  await expect(page.getByText("„Darin.txt“ verschoben.")).toBeVisible();
  await expect(entry(page, "Darin.txt")).toHaveCount(0);
  await undo(page).click();
  await expect(entry(page, "Darin.txt")).toBeVisible();

  await dragOver(
    page,
    entry(page, "Oben.txt"),
    page
      .getByRole("group", { name: "Seitenleiste" })
      .getByRole("link", { name: goal, exact: true }),
  );
  await expect(label(page)).toHaveText(`Nach „${goal}“ verschieben`);
  await page.mouse.up();
  await expect(
    page.getByText(`„Oben.txt“ nach „${goal}“ verschoben.`),
  ).toBeVisible();
  await expect(entry(page, "Oben.txt")).toHaveCount(0);
  await undo(page).click();
  await expect(entry(page, "Oben.txt")).toBeVisible();
});

test("asks for the place in the files of the workspace, and before others see a file", async ({
  page,
  member,
  colleague,
}) => {
  const goal = `Ziel ${member.workspace.name}`;
  member.addProject(goal);
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/dateien`);
  const chooser = page.waitForEvent("filechooser");
  await choose(page, add(page), "Datei hochladen");
  await page.getByRole("menuitem", { name: goal }).click();
  await (
    await chooser
  ).setFiles({
    name: "Angebot.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("Inhalt"),
  });
  const row = tableOf(page).getByRole("row", { name: /Angebot\.txt/ });
  await expect(row).toContainText(goal);
  await filesScanned(member.workspace.id);

  await choose(page, menuOf(page, "Angebot.txt"), "Verschieben");
  const sheet = page.getByRole("dialog", { name: /verschieben$/ });
  await sheet
    .getByRole("combobox", { name: "Ort" })
    .selectOption({ label: `${member.project.name} (Projekt)` });
  // The colleague is only in the project it goes to.
  await expect(sheet).toContainText(colleague.name);
  await sheet.getByRole("button", { name: "Verschieben", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await expect(row).toContainText(member.project.name);
  await undo(page).click();
  await expect(row).toContainText(goal);

  const filter = page.getByRole("button", { name: /^Nach Ort/ });
  await filter.focus();
  await page.keyboard.press("Enter");
  await page
    .getByRole("menuitemcheckbox", { name: member.project.name })
    .click();
  await expect(row).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`\\?ort=${member.project.id}$`));
});

test("fits a phone, also with large text", async ({ page, member }) => {
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 740 });
  const path = `${member.project.path}/dateien`;
  await page.goto(path);
  await upload(
    page,
    `Ein-sehr-langer-Name-ohne-Leerzeichen-${"x".repeat(60)}.txt`,
  );
  const link = entry(page, "Ein-sehr-langer-Name");
  await expect(link).toBeVisible();
  await fits(page);
  await enlarge(page);
  await fits(page);
  await link.click();
  await expect(page.getByRole("heading", { name: /^Ein-sehr/ })).toBeVisible();
  await fits(page);
  await enlarge(page);
  await fits(page);

  await page.getByRole("button", { name: "Mehr", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Mehr" })
    .getByRole("link", { name: "Dateien", exact: true })
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/workspaces/${member.workspace.id}/dateien$`),
  );
  await expect(link).toBeVisible();
});
