import type { Locator, Page } from "@playwright/test";
import { expect, goTo, hydrated, sql, test } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

const CLEAR = "rgba(0, 0, 0, 0)";

/** Of the frame and of the ground, once no change of the look is under way. */
const lookOf = (text: Locator) =>
  text.evaluate((element) => {
    const { borderTopColor, backgroundColor } = getComputedStyle(element);
    return { frame: borderTopColor, ground: backgroundColor };
  });
const isAtRest = (text: Locator) =>
  expect.poll(() => lookOf(text)).toEqual({ frame: CLEAR, ground: CLEAR });
const isWrittenIn = async (text: Locator) => {
  await expect(text).toBeFocused();
  await expect.poll(async () => (await lookOf(text)).frame).not.toBe(CLEAR);
  expect((await lookOf(text)).ground).toBe(CLEAR);
};
/** Where the first line stands. */
const firstLine = (text: Locator) =>
  text.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element.firstElementChild ?? element);
    const { x, y } = range.getClientRects()[0]!;
    return { x, y };
  });

async function check(page: Page, text: Locator, canHover: boolean) {
  await page.mouse.move(0, 0);
  await isAtRest(text);
  if (canHover) {
    await text.hover();
    await expect.poll(async () => (await lookOf(text)).ground).not.toBe(CLEAR);
    expect((await lookOf(text)).frame).toBe(CLEAR);
  }
  await text.click();
  await isWrittenIn(text);
  await text.evaluate((element: HTMLElement) => element.blur());
  await page.mouse.move(0, 0);
  await isAtRest(text);
}

for (const { screen, size } of SCREENS) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`a text shows its frame only while it is written in on ${screen}, ${colorScheme}`, async ({
      page,
      member,
    }) => {
      const { workspace } = member;
      const address = member.addTask("Lesen");
      sql(
        `UPDATE app.task SET description = 'Erste Zeile' WHERE workspace_id = '${workspace.id}' AND title = 'Lesen';`,
      );
      await member.signIn();
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize(size);
      await page.goto(address);
      const description = page.getByRole("textbox", {
        name: "Beschreibung",
        exact: true,
      });
      await expect(description).toHaveAttribute("contenteditable", "true");
      await expect(description).toContainText("Erste Zeile");
      const before = await firstLine(description);
      await check(page, description, true);
      await description.click();
      expect(await firstLine(description)).toEqual(before);

      // With the keyboard alone.
      await description.evaluate((element: HTMLElement) => element.blur());
      await page
        .getByRole("button", { name: "Als Markdown bearbeiten" })
        .focus();
      await page.keyboard.press("Tab");
      await isWrittenIn(description);

      member.mayEdit(false);
      await goTo(page, address);
      const main = page.getByRole("main");
      await expect(main.getByText("Erste Zeile")).toBeVisible();
      await expect(description).toHaveCount(0);
      await expect(main.locator(".quiet-text")).toHaveCount(0);
    });
  }
}

test("a field with text and the description of a project look the same", async ({
  page,
  member,
}) => {
  const { project, userId } = member;
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${project.id}' AND user_id = '${userId}';`,
  );
  await member.signIn();
  await page.goto(`${project.path}/einstellungen`);
  const description = page.getByRole("textbox", { name: "Beschreibung" });
  await hydrated(description);
  await expect(description).toHaveAttribute(
    "placeholder",
    "Tippe, um eine Beschreibung zu ergänzen.",
  );
  await check(page, description, true);

  member.addField("Notiz");
  await goTo(page, member.addTask("Schreiben"));
  const add = page
    .getByRole("main")
    .getByRole("button", { name: "Angabe", exact: true });
  await hydrated(add);
  await add.click();
  await page.getByRole("menuitem", { name: "Notiz", exact: true }).click();
  const note = page.getByRole("textbox", { name: "Notiz" });
  await isWrittenIn(note);
  await note.fill("Erste Zeile\nZweite Zeile");
  await page.keyboard.press("Control+Enter");
  const line = page.locator('[data-tip="Notiz ändern"]');
  await expect(line).toBeVisible();
  // A save that is under way when the test ends would meet the removal of the workspace.
  await expect(saveMark(page.locator("form", { has: line }))).toBeAttached();
  const box = (await line.boundingBox())!;
  await line.click();
  await isWrittenIn(note);
  expect(
    (await line.or(note).filter({ visible: true }).boundingBox())!.height,
  ).toBe(box.height);
});
