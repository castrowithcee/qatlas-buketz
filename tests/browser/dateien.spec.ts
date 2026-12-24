import type { Locator, Page } from "@playwright/test";
import { filesScanned } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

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
  await page.goto("/papierkorb");
  const restore = page
    .getByRole("list", { name: "Treffer" })
    .getByRole("button", { name: "Wiederherstellen: Mietvertrag.txt" });
  await hydrated(restore);
  await restore.click();
  await page.getByRole("link", { name: "Öffnen", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`${path}/[0-9a-f-]{36}$`));
  await expect(
    page.getByRole("heading", { name: "Mietvertrag.txt", exact: true }),
  ).toBeVisible();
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
