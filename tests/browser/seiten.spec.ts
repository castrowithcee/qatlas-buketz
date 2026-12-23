import { devices, type Page } from "@playwright/test";
import { expect, hydrated, openBeside, test } from "./fixtures";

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

  const menu = page.getByRole("button", { name: `Aktionen für ${title}` });
  await hydrated(menu);
  await menu.tap();
  await page
    .getByRole("menuitem", { name: "An anderen Ort verschieben" })
    .tap();
  const sheet = page.getByRole("dialog", { name: `„${title}“ verschieben` });
  await sheet.getByLabel("Neuer Ort").selectOption("Ziel (Projekt)");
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
