import { expect, type Page } from "@playwright/test";
import {
  chooseOption,
  choosePerson,
  listOf,
  personIn,
  typePerson,
} from "./choose-option";
import { componentTest } from "./component-page";

const control = (page: Page, name: string) =>
  page.getByRole("combobox", { name, exact: true });
const option = (page: Page, name: string) =>
  page.getByRole("option", { name, exact: true });

const test = componentTest("tests/browser/select-list-page.tsx", (page) =>
  expect(control(page, "Farbe")).toBeVisible(),
);

async function openSheet(page: Page) {
  await page.getByRole("button", { name: "Blatt öffnen" }).click();
  const sheet = page.getByRole("dialog", { name: "Blatt" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("searches a list in a window by keyboard, and Escape closes the list alone", async ({
  page,
}) => {
  const sheet = await openSheet(page);
  const place = control(page, "Ort");
  await place.focus();
  await page.keyboard.press("ArrowDown");
  await listOf(place);
  const search = page.getByRole("searchbox", { name: "Ort durchsuchen" });
  await expect(search).toBeFocused();
  await expect(page.getByRole("group", { name: "Früher" })).toBeVisible();
  await page.keyboard.type("GOR");
  await expect(page.getByRole("option")).toHaveText(["Görlitz"]);

  await page.keyboard.press("Escape");
  await expect(search).toBeHidden();
  await expect(place).toBeFocused();
  await expect(sheet).toBeVisible();

  // The first letter opens it, and the first entry that fits is taken.
  await page.keyboard.type("lub");
  await listOf(place);
  await expect(search).toHaveValue("lub");
  await page.keyboard.press("Enter");
  await expect(place).toHaveText("Lübeck");
  await expect(place).toBeFocused();
  await expect(sheet).toBeVisible();

  await page.keyboard.press("Tab");
  await expect(page.getByRole("button", { name: "Senden" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.locator("output")).toHaveText("status=a&ort=L%C3%BCbeck");
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("goes with the arrows past what is disabled, and leaves with Tab", async ({
  page,
}) => {
  await openSheet(page);
  const place = control(page, "Ort");
  await chooseOption(place, "Celle");
  await expect(place).toBeFocused();
  await page.keyboard.press("Enter");
  await listOf(place);
  await expect(option(page, "Dresden")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await page.keyboard.press("ArrowDown");
  const search = page.getByRole("searchbox");
  await expect(search).toHaveAttribute("aria-activedescendant", /.+/);
  await page.keyboard.press("Enter");
  await expect(place).toHaveText("Essen");

  await page.keyboard.press("Enter");
  await listOf(place);
  await page.keyboard.press("Tab");
  await expect(search).toBeHidden();
  await expect(page.getByRole("button", { name: "Senden" })).toBeFocused();
  await expect(place).toHaveText("Essen");
});

test("has the focus on its entry each time it opens with a key", async ({
  page,
}) => {
  const color = control(page, "Farbe");
  for (let round = 0; round < 3; round++) {
    await color.focus();
    await page.keyboard.press("Enter");
    await expect(option(page, "Türkis")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(color).toBeFocused();
  }
});

test("takes what is typed before the focus is in the list", async ({
  page,
}) => {
  const button = page.getByRole("button", { name: "Farbe wählen" });
  const list = page.getByRole("listbox", { name: "Farben" });
  // The second time its code is there.
  await button.click();
  await expect(list).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button).toBeFocused();

  // Opened with a key, the focus waits for what is moving on the page.
  await button.evaluate((element: HTMLElement) => {
    element.style.transition = "margin-left 200ms";
    element.style.marginLeft = "0";
    void element.offsetLeft;
    element.style.marginLeft = "40px";
  });
  await page.keyboard.press("Enter");
  await expect(button).not.toBeFocused();
  await page.keyboard.type("Grün");
  await page.keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(page.getByText("Gewählt: Grün")).toBeVisible();
});

test("closes with a second click and with one beside it", async ({ page }) => {
  const color = control(page, "Farbe");
  await color.click();
  await listOf(color);
  await expect(option(page, "Türkis")).toBeFocused();
  await color.click();
  await expect(option(page, "Türkis")).toBeHidden();
  await color.click();
  await listOf(color);
  await page.mouse.click(5, 5);
  await expect(option(page, "Türkis")).toBeHidden();
  await expect(color).toHaveText("Türkis");
});

test("says what is missing where it is", async ({ page }) => {
  const sheet = await openSheet(page);
  await sheet.getByRole("button", { name: "Senden" }).click();
  const place = control(page, "Ort");
  await expect(place).toBeFocused();
  await expect(place).toHaveAccessibleDescription("Bitte ausfüllen");
  await expect(sheet.getByRole("alert")).toBeInViewport();
  await chooseOption(place, "Bonn");
  await expect(sheet.getByRole("alert")).toHaveCount(0);
});

test("opens 500 entries at the chosen one and draws only what is seen", async ({
  page,
}) => {
  const many = control(page, "Viele");
  await many.click();
  await listOf(many);
  await expect(option(page, "Eintrag 250")).toBeInViewport({ ratio: 1 });
  expect(await page.getByRole("option").count()).toBeLessThan(60);
  await page.keyboard.press("ArrowUp");
  await expect(option(page, "Eintrag 249")).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await chooseOption(many, "Eintrag 499");
  await expect(many).toHaveText("Eintrag 499");
});

for (const [where, size] of [
  ["wide screen", { width: 1280, height: 800 }],
  ["phone", { width: 375, height: 667 }],
] as const) {
  test(`finds one of 500 people by keyboard on a ${where}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    const person = control(page, "Person");
    await expect(person).toHaveText(/Frida Fort$/);
    await typePerson(person, "Emil Nummer 44", "nummer 44");
    await choosePerson(person, "Dora Nummer 3");

    // Whoever was chosen last comes first, with the group beside the name.
    await person.click();
    const list = await listOf(person);
    await expect(list.getByRole("group", { name: "Zuletzt" })).toContainText(
      "Dora Nummer 3Design",
    );
    await expect(personIn(list, "Dora Nummer 3")).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // The arrows lead beyond those that were there at first.
    for (let n = 0; n < 30; n++) await page.keyboard.press("ArrowDown");
    await expect
      .poll(() => page.getByRole("option").count())
      .toBeGreaterThan(30);
    await page.keyboard.press("Escape");
    await expect(list).toBeHidden();
    await expect(person).toBeFocused();
    await expect(person).toHaveText(/Dora Nummer 3$/);
  });
}

test("takes a press during which the answer of the search arrives", async ({
  page,
}) => {
  const person = control(page, "Person");
  await person.click();
  const list = await listOf(person);
  const entry = personIn(list, "Dora Nummer 3");
  await entry.hover();
  const top = (await entry.boundingBox())!.y;
  await list.getByRole("searchbox").fill("Dora Nummer 3");
  await page.mouse.down();
  // Far longer than the answer takes, after which it is the first one.
  await page.waitForTimeout(500);
  expect((await entry.boundingBox())!.y).toBe(top);
  await page.mouse.up();
  await expect(list).toBeHidden();
  await expect(person).toHaveText(/Dora Nummer 3$/);
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`opens from the bottom on a phone, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 375, height: 667 });
    await openSheet(page);
    const status = control(page, "Status");
    // Entry and value look the same: the sign of the status stands beside its name.
    await expect(status.locator("[data-mark=open]")).toBeVisible();
    await status.click();
    const list = await listOf(status);
    const box = (await list.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(375);
    expect(Math.round(box.y + box.height)).toBe(667);
    const done = option(page, "Erledigt");
    expect((await done.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await expect(done.locator("[data-mark=done]")).toBeVisible();
    await expect(list).toHaveCSS(
      "background-color",
      colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(31, 34, 40)",
    );
    await done.click();
    await expect(status).toHaveText("Erledigt");
    await expect(status.locator("[data-mark=done]")).toBeVisible();

    // Beside the sheet of the list: it closes, the window below stays.
    await status.click();
    await listOf(status);
    await page.mouse.click(180, 20);
    await expect(list).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Blatt" })).toBeVisible();
  });
}
