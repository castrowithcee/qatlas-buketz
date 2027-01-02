import type { Page } from "@playwright/test";
import { addStore, SECRET } from "./apps";
import { expect, goTo, hydrated, test } from "./fixtures";
import { chooseOption } from "./choose-option";
import { saveMark } from "./save-mark";

const FIRST = "Riesling vom Kalkstein";

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const block = (page: Page, name: string | RegExp) =>
  page.getByRole("application").getByRole("group", { name });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

test("makes an app from a template that shows the wines without another step", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  await page.goto(
    `/workspaces/${member.workspace.id}/bases/${store.base}/apps`,
  );
  await hydrated(button(page, "App"));
  await button(page, "App").focus();
  await page.keyboard.press("Enter");
  const sheet = page.getByRole("dialog", { name: "App anlegen" });
  await expect(sheet.getByLabel("Name", { exact: true })).toBeFocused();
  await page.keyboard.type("Lager");
  await expect(
    sheet.getByRole("radio", { name: /^Liste mit Details/ }),
  ).toBeChecked();
  await expect(sheet.getByLabel("Tabelle")).toHaveText(SECRET.table);
  // Says of another table what it lacks.
  await chooseOption(sheet.getByLabel("Tabelle"), "Bestellungen");
  const gallery = sheet.getByRole("radio", { name: /^Galerie/ });
  await expect(gallery).toBeDisabled();
  await expect(
    sheet.getByText("In „Bestellungen“ fehlt ein Feld vom Typ Datei"),
  ).toBeVisible();
  await chooseOption(sheet.getByLabel("Tabelle"), SECRET.table);
  await expect(gallery).toBeEnabled();
  await sheet.getByLabel("Name", { exact: true }).press("Enter");

  await expect(page).toHaveURL(/\/apps\/[0-9a-f-]{36}\/bearbeiten$/);
  await expect(block(page, /^Feld „Name“/)).toContainText(FIRST);
  await expect(block(page, /^Feld „Weingut“/)).toContainText("Weingut Sander");
  await expect(block(page, /^Feld „Etikett“/)).toHaveAccessibleName(
    /, Spalte 1, Zeile 1, 4 breit, 6 hoch$/,
  );
  await hydrated(button(page, "Veröffentlichen"));
  await button(page, "Veröffentlichen").click();
  const publishing = page.getByRole("dialog");
  await publishing.getByRole("button", { name: "Veröffentlichen" }).click();
  await expect(publishing).toBeHidden();
  await expect(page.locator("[data-publication]")).toHaveText("Veröffentlicht");

  const path = new URL(page.url()).pathname.replace(/\/bearbeiten$/, "");
  await goTo(page, path);
  await expect(page.getByRole("region", { name: FIRST })).toContainText(
    "Weingut Sander",
  );
  await expect(
    page.getByRole("button", { name: /^Barbera d’Asti/ }),
  ).toBeVisible();
  // On a phone the list comes first, and an entry opens alone.
  await page.setViewportSize({ width: 375, height: 740 });
  await goTo(page, path);
  const barbera = page.getByRole("button", { name: /^Barbera d’Asti/ });
  await hydrated(barbera);
  await barbera.click();
  await expect(
    page.getByRole("region", { name: "Barbera d’Asti" }),
  ).toContainText("Cascina Bertoldi");
});

test("adds pages with views, and fills one anew with another table", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 1000 });
  await member.signIn();
  const store = await addStore(page, member);
  const app = await store.addApp("Lager", [], false);
  await page.goto(`${app.inWorkspace}/bearbeiten`);
  const create = button(page, "Seite anlegen");
  await hydrated(create);
  async function add(name: string, template: RegExp) {
    await create.click();
    const sheet = page.getByRole("dialog", { name: "Seite anlegen" });
    await sheet.getByLabel("Name", { exact: true }).fill(name);
    await sheet.getByRole("radio", { name: template }).check();
    await sheet.getByRole("button", { name: "Anlegen" }).click();
    await expect(sheet).toBeHidden();
    await expect(
      page.getByRole("heading", { level: 2, name, exact: true }),
    ).toBeVisible();
  }

  await add("Heute", /^Dashboard/);
  await expect(block(page, /^Kennzahl „Anzahl“/)).toContainText("5");
  await expect(block(page, /^Kennzahl „Summe Bestand“/)).toContainText("231");
  await expect(block(page, /^Diagramm „Einträge nach Rebsorte“/)).toBeVisible();
  await expect(block(page, /^Ansicht „Alle Einträge“/)).toContainText(FIRST);
  await add("Bilder", /^Galerie/);
  await expect(block(page, /^Ansicht „Karten“/)).toContainText(FIRST);
  await add("Sorten", /^Kanban/);
  await expect(block(page, /^Ansicht „Nach Rebsorte“/)).toContainText(
    "Grauburgunder",
  );
  await add("Erfassen", /^Formular/);
  await expect(block(page, /^Formular „Neuer Eintrag“/)).toContainText(
    "Weingut",
  );
  await saved(page);

  await add("Weine", /^Liste mit Details/);
  await expect(block(page, /^Feld „Weingut“/)).toContainText("Weingut Sander");
  await chooseOption(
    page
      .getByRole("complementary", { name: "Einstellungen" })
      .getByLabel("Tabelle"),
    "Bestellungen",
  );
  const sheet = page.getByRole("dialog", { name: "Tabelle wechseln?" });
  await expect(sheet).toContainText("Feld „Weingut“");
  await sheet.getByRole("button", { name: "Wechseln und neu füllen" }).click();
  await expect(block(page, /^Feld „Nummer“/)).toContainText("B-1039");
  await expect(block(page, /^Feld „Weingut“/)).toHaveCount(0);
  await button(page, "Rückgängig").first().click();
  await expect(block(page, /^Feld „Weingut“/)).toContainText("Weingut Sander");
  await expect(block(page, /^Feld „Nummer“/)).toHaveCount(0);
  await saved(page);
});
