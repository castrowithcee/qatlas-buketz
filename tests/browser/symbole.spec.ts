import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { expect, hydrated, openBeside, reload, sql, test } from "./fixtures";

type Workspace = { id: string; name: string };
type Project = { id: string; name: string; path: string };

/** Only who manages a project may choose its symbol. */
const manage = ({ project, userId }: { project: Project; userId: string }) =>
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );

const windowOf = (page: Page, name: string) =>
  page.getByRole("dialog", { name: `Symbol für „${name}“` });
/** The tile in the head of the project, which opens the window. */
const tile = (page: Page, name: string) =>
  page
    .getByRole("main")
    .getByRole("button", { name: `Symbol von „${name}“ ändern` });
const inSidebar = (page: Page, name: string) =>
  page
    .getByRole("group", { name: "Seitenleiste" })
    .getByRole("link", { name, exact: true });

async function open(page: Page, name: string): Promise<Locator> {
  await hydrated(tile(page, name));
  await tile(page, name).click();
  const sheet = windowOf(page, name);
  await expect(sheet.getByRole("tablist")).toBeVisible();
  return sheet;
}
/** The preview of what "Übernehmen" would store. */
const chosenIn = (sheet: Locator) =>
  sheet.locator("figcaption").filter({ hasText: /^Neu/ });
const take = (sheet: Locator) =>
  sheet.getByRole("button", { name: "Übernehmen" }).click();

/** The icon stands there, and its shape has arrived. */
async function hasIcon(place: Locator, icon: string) {
  const use = place.locator(`use[href$="#${icon}"]`).first();
  await expect(use).toBeVisible();
}
/** The image stands there, loaded and square. */
async function hasImage(place: Locator) {
  const image = place.locator('img[data-symbol="image"]').first();
  await expect(image).toBeVisible();
  await expect
    .poll(() =>
      image.evaluate((it: HTMLImageElement) => [
        it.naturalWidth,
        it.naturalHeight,
      ]),
    )
    .toEqual([256, 256]);
  return (await image.getAttribute("src"))!;
}

/** Puts a stored image on the project, as if somebody had chosen it. */
function addImage(project: Project, workspace: Workspace) {
  const pixel =
    "89504e470d0a1a0a0000000d4948445200000001000000010802000000907753de0000000c49444154789c6390efcf060001ea011a05fe4e410000000049454e44ae426082";
  const image = randomUUID();
  sql(`BEGIN;
INSERT INTO app.symbol (workspace_id, project_id) VALUES ('${workspace.id}', '${project.id}');
INSERT INTO app.symbol_image (id, symbol_id, content_type, size, sha256, content, scan_state)
  SELECT '${image}', '${project.id}', 'image/png', length(c), encode(sha256(c), 'hex'), c, 'clean'
    FROM (SELECT decode('${pixel}', 'hex') AS c) x;
UPDATE app.symbol SET image_id = '${image}', shows_image = true WHERE id = '${project.id}';
COMMIT;`);
}

test("finds an icon by a German word and shows it wherever the project is named", async ({
  page,
  member,
}) => {
  const { project, workspace } = member;
  manage(member);
  await member.signIn();
  await page.goto(project.path);
  const sheet = await open(page, project.name);
  const search = sheet.getByRole("searchbox", { name: "Symbol suchen" });
  await search.fill("wein");
  await sheet.locator('input[type="radio"][value="wine"]').check();
  await sheet.getByRole("tab", { name: "Farbe" }).click();
  await sheet.getByRole("button", { name: "Eigene Farbe wählen" }).click();
  const value = sheet.getByRole("textbox", { name: "Farbwert" });
  await value.fill("#102a6b");
  await value.press("Enter");
  await page.keyboard.press("Escape");
  await expect(value).toBeHidden();
  const beside = await openBeside(page, `/workspaces/${workspace.id}/projekte`);
  const row = beside.getByRole("row").filter({ hasText: project.name });
  await expect(row).toBeVisible();
  await expect(row.locator("use")).toHaveCount(0);

  await take(sheet);
  await expect(sheet).toBeHidden();
  await hasIcon(tile(page, project.name), "wine");
  await hasIcon(inSidebar(page, project.name), "wine");
  // Another window follows by itself.
  await hasIcon(row, "wine");
  await hasIcon(inSidebar(beside, project.name), "wine");

  await page.keyboard.press("Control+k");
  const found = page.getByRole("dialog", { name: "Suchen", exact: true });
  await found
    .getByRole("combobox", { name: "Alles durchsuchen" })
    .fill(project.name);
  await hasIcon(
    found.getByRole("option").filter({ hasText: project.name }).first(),
    "wine",
  );
  await page.keyboard.press("Escape");

  // The color is still the own one, and goes when that is asked for.
  const again = await open(page, project.name);
  await again.getByRole("tab", { name: "Farbe" }).click();
  await expect(again.getByText("(#102a6b, gewählt)")).toBeVisible();
  await again.getByRole("button", { name: "Ohne Farbe" }).click();
  await take(again);
  await expect(again).toBeHidden();
  await reload(page);
  await hasIcon(tile(page, project.name), "wine");
  const without = await open(page, project.name);
  await without.getByRole("tab", { name: "Farbe" }).click();
  await expect(
    without.getByRole("button", { name: "Ohne Farbe" }),
  ).toHaveAttribute("aria-pressed", "true");
});

test("keeps an image when the choice of an icon is cancelled", async ({
  page,
  member,
}) => {
  const { project, workspace } = member;
  manage(member);
  addImage(project, workspace);
  await member.signIn();
  await page.goto(project.path);
  const image = inSidebar(page, project.name).locator("img");
  await expect(image).toBeVisible();
  const stored = (await image.getAttribute("src"))!;

  for (const leave of ["Abbrechen", "Escape"]) {
    const sheet = await open(page, project.name);
    await sheet.getByRole("tab", { name: "Symbol" }).click();
    await sheet.getByRole("radio").first().check();
    await expect(chosenIn(sheet)).toBeVisible();
    if (leave === "Escape") await page.keyboard.press(leave);
    else await sheet.getByRole("button", { name: leave }).click();
    await expect(sheet).toBeHidden();
    await expect(image).toHaveAttribute("src", stored);
  }

  // Taken over it hides the image, which can be shown again without a new upload.
  const icon = await open(page, project.name);
  await icon.getByRole("tab", { name: "Symbol" }).click();
  await icon.getByRole("radio").first().check();
  await take(icon);
  await expect(icon).toBeHidden();
  await expect(image).toHaveCount(0);
  const back = await open(page, project.name);
  await back.getByRole("tab", { name: "Bild" }).click();
  await back.getByRole("button", { name: "Dieses Bild verwenden" }).click();
  await take(back);
  await expect(back).toBeHidden();
  await expect(image).toHaveAttribute("src", stored);
});

test("makes a wide image and an SVG small and square", async ({
  page,
  member,
}) => {
  const { project } = member;
  manage(member);
  await member.signIn();
  await page.goto(project.path);
  const wide = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 1200;
    canvas.height = 300;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#1f8f6b";
    context.fillRect(0, 0, 1200, 300);
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  const drawing = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="80" viewBox="0 0 40 80">
<script>document.title = "x"</script><path d="M0 80 20 0 40 80z" fill="#8c2f3f"/></svg>`;

  let before = "";
  for (const file of [
    {
      name: "breit.png",
      mimeType: "image/png",
      buffer: Buffer.from(wide, "base64"),
    },
    {
      name: "form.svg",
      mimeType: "image/svg+xml",
      buffer: Buffer.from(drawing),
    },
  ]) {
    const sheet = await open(page, project.name);
    await sheet.getByRole("tab", { name: "Bild" }).click();
    await sheet.locator('input[type="file"]').setInputFiles(file);
    await expect(chosenIn(sheet)).toBeVisible();
    await take(sheet);
    // Once it is scanned it appears by itself.
    const place = inSidebar(page, project.name);
    await expect(async () => {
      expect(await hasImage(place)).not.toBe(before);
    }).toPass();
    before = await hasImage(place);
    if (await sheet.isVisible()) await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    const answer = await page.request.get(before);
    expect(answer.headers()["content-type"]).toMatch(
      /^image\/(png|webp|jpeg)$/,
    );
    expect((await answer.body()).length).toBeLessThanOrEqual(256 * 1024);
  }
});

test("chooses with the keyboard alone, from the menu of the project", async ({
  page,
  member,
}) => {
  const { project } = member;
  manage(member);
  await member.signIn();
  await page.goto(project.path);
  const menu = page
    .getByRole("main")
    .getByRole("button", { name: `Aktionen für Projekt ${project.name}` });
  await hydrated(menu);
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("menuitem", { name: "Umbenennen" }),
  ).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");

  const sheet = windowOf(page, project.name);
  const tab = (name: string) => sheet.getByRole("tab", { name });
  await expect(tab("Symbol")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(tab("Farbe")).toBeFocused();
  await expect(sheet.getByRole("radio")).toHaveCount(20);
  await page.keyboard.press("ArrowLeft");
  await expect(tab("Symbol")).toBeFocused();
  await sheet.getByRole("searchbox", { name: "Symbol suchen" }).focus();
  await page.keyboard.type("wein");
  const icon = sheet.locator('input[type="radio"][value="wine"]');
  await icon.focus();
  await page.keyboard.press("Space");
  await expect(icon).toBeChecked();
  await sheet.getByRole("button", { name: "Übernehmen" }).focus();
  await page.keyboard.press("Enter");
  await expect(sheet).toBeHidden();
  await expect(menu).toBeFocused();
  await hasIcon(inSidebar(page, project.name), "wine");
});

test("fits on a phone, also with large text", async ({ page, member }) => {
  const { project } = member;
  manage(member);
  await member.signIn();
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto(project.path);
  const sheet = await open(page, project.name);
  const fits = async () => {
    for (const name of ["Symbol", "Farbe", "Bild"]) {
      await sheet.getByRole("tab", { name }).click();
      await expect(
        sheet.getByRole("button", { name: "Übernehmen" }),
      ).toBeInViewport();
      expect(
        await sheet.evaluate((dialog) =>
          [dialog, ...dialog.querySelectorAll("*")]
            .filter((it) => getComputedStyle(it).overflowY === "auto")
            .every((it) => it.scrollWidth <= it.clientWidth),
        ),
        name,
      ).toBe(true);
    }
  };
  await fits();
  await page.addStyleTag({ content: "html { font-size: 200%; }" });
  await fits();
  await sheet.getByRole("tab", { name: "Symbol" }).click();
  await sheet.locator('input[type="radio"][value="wine"]').check();
  await take(sheet);
  await expect(sheet).toBeHidden();
  await hasIcon(tile(page, project.name), "wine");
});

test("shows a reader the symbol but no way to change it", async ({
  page,
  member,
}) => {
  const { project, workspace } = member;
  sql(
    `INSERT INTO app.symbol (workspace_id, project_id, icon) VALUES ('${workspace.id}', '${project.id}', 'wine');`,
  );
  await member.signIn();
  await page.goto(project.path);
  await hasIcon(inSidebar(page, project.name), "wine");
  await expect(tile(page, project.name)).toHaveCount(0);
});
