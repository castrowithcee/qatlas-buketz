import { devices, type Page } from "@playwright/test";
import { choosePlace, expect, hydrated, openBeside, test } from "./fixtures";

test.use({
  viewport: devices["iPhone 13"].viewport,
  isMobile: true,
  hasTouch: true,
});

test("adds a page on a phone, moves it to another project and opens it there", async ({
  page,
  member,
}) => {
  const goal = member.addProject("Ziel");
  const title = `Seite ${member.workspace.name}`;
  await member.signIn();
  await page.goto(`${member.project.path}/dokumentation`);

  const add = page.getByRole("link", { name: "Erste Seite anlegen" });
  await hydrated(add);
  await add.tap();
  await page.getByLabel("Titel", { exact: true }).fill(title);
  await page.getByRole("button", { name: "Seite anlegen" }).tap();
  const heading = (shown: Page) =>
    shown.getByRole("heading", { name: title, exact: true });
  await expect(heading(page)).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("textbox", { name: "Inhalt der Seite" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1);
  // The path line names the place, the title stands over the text and is written in place.
  const way = page.getByRole("navigation", { name: "Pfad" });
  await expect(way).toContainText(title);
  await hydrated(heading(page));
  await expect(
    page.getByRole("textbox", { name: "Inhalt der Seite" }),
  ).toBeVisible();
  await heading(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" neu");
  await expect(way).toContainText(`${title} neu`);
  await page.keyboard.press("ArrowDown");
  await expect(
    page.getByRole("textbox", { name: "Inhalt der Seite" }),
  ).toBeFocused();
  await expect(
    page.getByRole("button", { name: `Aktionen für ${title} neu` }),
  ).toBeVisible();
  await page.getByRole("heading", { name: `${title} neu` }).fill(title);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("button", { name: `Aktionen für ${title}`, exact: true }),
  ).toBeVisible();

  const menu = page.getByRole("button", { name: `Aktionen für ${title}` });
  await hydrated(menu);
  await menu.tap();
  await page
    .getByRole("menuitem", { name: "An anderen Ort verschieben" })
    .tap();
  const sheet = page.getByRole("dialog", { name: `„${title}“ verschieben` });
  await choosePlace(sheet, "Neuer Ort", "Ziel");
  await sheet.getByRole("button", { name: "Weiter" }).tap();
  await expect(sheet.getByText("1 Seite kommt nach „Ziel“.")).toBeVisible();
  await sheet.getByRole("button", { name: "Jetzt verschieben" }).tap();
  await expect(page).toHaveURL(new RegExp(`${goal.path}/dokumentation/.+`));
  await expect(heading(page)).toBeVisible();

  const other = await openBeside(page, `${goal.path}/dokumentation`);
  const link = other.getByRole("link", { name: title, exact: true });
  await hydrated(link);
  await link.tap();
  await expect(heading(other)).toBeVisible();

  // The page stays in its project, whose pages are one tap away.
  const tree = other.getByRole("button", { name: "Seiten zeigen" });
  await tree.tap();
  const pages = other.getByRole("dialog", { name: "Ziel" });
  await expect(
    pages.getByRole("link", { name: title, exact: true }),
  ).toHaveAttribute("aria-current", "page");
  await expect(other.getByRole("complementary")).toHaveCount(0);
});

test("deletes an open page with its subpage and takes it back", async ({
  page,
  member,
}) => {
  await member.signIn();
  const docs = `${member.project.path}/dokumentation`;
  const add = async (path: string, title: string) => {
    await page.goto(path);
    const field = page.getByLabel("Titel", { exact: true });
    await hydrated(field);
    await field.fill(title);
    await page.getByRole("button", { name: "Seite anlegen" }).tap();
    await expect(
      page.getByRole("heading", { name: title, exact: true }),
    ).toBeVisible();
    await expect(page).toHaveURL(/\/dokumentation\/[0-9a-f-]{36}$/);
    return new URL(page.url()).pathname;
  };
  const above = await add(`${docs}/neu`, "Oben");
  const work = await openBeside(
    page,
    `${docs}/neu?unter=${above.split("/").at(-1)}`,
  );
  const field = work.getByLabel("Titel", { exact: true });
  await hydrated(field);
  await field.fill("Darunter");
  await work.getByRole("button", { name: "Seite anlegen" }).tap();
  await expect(
    work.getByRole("heading", { name: "Darunter", exact: true }),
  ).toBeVisible();

  // The other tab shows the subpage while the page above it is deleted.
  const menu = page.getByRole("button", { name: "Aktionen für Oben" });
  await hydrated(menu);
  await menu.tap();
  await page.getByRole("menuitem", { name: "Löschen" }).tap();
  const sheet = page.getByRole("dialog", { name: "„Oben“ löschen?" });
  await expect(sheet.getByText("1 Unterseite geht mit.")).toBeVisible();
  await sheet.getByRole("button", { name: "Löschen" }).tap();
  await expect(page).toHaveURL(new RegExp(`${docs}$`));
  // Not lost with the page.
  await expect(page.locator("body")).not.toBeFocused();
  await expect(work.getByText("Diese Seite wurde gelöscht.")).toBeVisible();

  await page.getByRole("button", { name: "Rückgängig" }).tap();
  await expect(page.getByText("„Oben“ ist wiederhergestellt.")).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Oben", exact: true }),
  ).toBeVisible();
  await expect(work.getByText("Diese Seite wurde gelöscht.")).toHaveCount(0);
});
