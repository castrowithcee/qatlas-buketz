import { expect, type Page } from "@playwright/test";
import { componentTest } from "./component-page";
import { calendarOf, enterDate } from "./enter-date";

const control = (page: Page, name: string) =>
  page.getByRole("combobox", { name, exact: true });
/** By how a screen reader names it, such as "24. Februar 2027". */
const day = (page: Page, name: string) =>
  page.getByRole("grid").getByRole("button", { name: `, ${name}` });

const test = componentTest(
  "tests/browser/date-field-page.tsx",
  async (page) => {
    await page.clock.setFixedTime(new Date(2026, 11, 29, 12));
    await expect(control(page, "Termin")).toBeVisible();
  },
);

async function openSheet(page: Page) {
  await page.getByRole("button", { name: "Blatt öffnen" }).click();
  const sheet = page.getByRole("dialog", { name: "Blatt" });
  await expect(sheet).toBeVisible();
  return sheet;
}

test("is typed and sent by keyboard in a window, and Escape closes the calendar alone", async ({
  page,
}) => {
  const sheet = await openSheet(page);
  const deadline = control(page, "Deadline");
  await deadline.focus();
  await page.keyboard.press("ArrowDown");
  const calendar = await calendarOf(deadline);
  await expect(calendar.getByRole("textbox")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(calendar).toBeHidden();
  await expect(deadline).toBeFocused();
  await expect(sheet).toBeVisible();

  // The first key opens it.
  await page.keyboard.type("morgen");
  await calendarOf(deadline);
  await expect(calendar.getByRole("textbox")).toHaveValue("morgen");
  await page.keyboard.press("Enter");
  await expect(deadline).toHaveText("Mi., 30. Dez. 2026");
  await expect(deadline).toBeFocused();

  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Uhrzeit")).toBeFocused();
  await page.keyboard.type("1730");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Uhrzeit")).toHaveValue("17:30");
  await expect(control(page, "Von")).toBeFocused();
  // As in every other field of a form.
  await page.keyboard.press("Enter");
  await expect(page.locator("output")).toHaveText(
    "tag=2026-12-30&zeit=17%3A30&von=&bis=",
  );
  await page.keyboard.press("Escape");
  await expect(sheet).toBeHidden();
});

test("goes from day to day with the arrows, also into the next month", async ({
  page,
}) => {
  await openSheet(page);
  const deadline = control(page, "Deadline");
  await deadline.click();
  await calendarOf(deadline);
  await page.keyboard.press("ArrowDown");
  await expect(day(page, "24. Februar 2027")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(day(page, "3. März 2027")).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(day(page, "2. März 2027")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(deadline).toHaveText("Di., 2. März 2027");
  await expect(deadline).toBeFocused();
});

test("refuses what is no day, where it stands and when it is sent", async ({
  page,
}) => {
  const sheet = await openSheet(page);
  const deadline = control(page, "Deadline");
  await deadline.click();
  const calendar = await calendarOf(deadline);
  await calendar.getByRole("textbox").fill("31.2.");
  await page.keyboard.press("Enter");
  await expect(calendar.getByRole("alert")).toBeVisible();

  // Left with it, the field keeps it and the form is not sent. The calendar covers the button.
  await sheet.getByRole("heading", { name: "Blatt" }).click();
  await expect(calendar).toBeHidden();
  await expect(deadline).toHaveText("31.2.");
  await expect(deadline).toHaveAccessibleDescription(/kein Datum/);
  await sheet.getByRole("button", { name: "Senden" }).click();
  await expect(deadline).toBeFocused();
  await expect(page.locator("output")).toBeEmpty();

  await enterDate(deadline, "24.2.");
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await sheet.getByRole("button", { name: "Senden" }).click();
  await expect(page.locator("output")).toHaveText(/^tag=2027-02-24&/);
});

test("keeps to the first and the last day", async ({ page }) => {
  const date = control(page, "Termin");
  await date.click();
  const calendar = await calendarOf(date);
  // Opened before the first day, it shows the month of that.
  await expect(calendar.getByRole("grid")).toHaveAccessibleName(/Februar 2027/);
  await expect(day(page, "9. Februar 2027")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await expect(calendar.getByRole("button", { name: "Heute" })).toBeDisabled();
  await calendar.getByRole("button", { name: "Nächster Monat" }).click();
  await expect(day(page, "21. März 2027")).toHaveAttribute(
    "aria-disabled",
    "true",
  );
  await day(page, "20. März 2027").click();
  await expect(date).toHaveText("Sa., 20. März 2027");
  await expect(date).toBeFocused();

  await date.click();
  await calendarOf(date);
  await calendar.getByRole("button", { name: "Leeren" }).click();
  await expect(calendar).toBeHidden();
  await expect(date).toHaveText("Datum wählen");
});

test("closes with a second click and with one beside it", async ({ page }) => {
  const date = control(page, "Termin");
  await date.click();
  const calendar = await calendarOf(date);
  await date.click();
  await expect(calendar).toBeHidden();
  await date.click();
  await calendarOf(date);
  await page.mouse.click(5, 5);
  await expect(calendar).toBeHidden();
});

test("picks a day and leaves the time to be typed", async ({ page }) => {
  const from = control(page, "Erfasst ab");
  await from.click();
  const calendar = await calendarOf(from);
  await day(page, "30. Dezember 2026").click();
  await expect(calendar.getByRole("textbox")).toBeFocused();
  await page.keyboard.type("9:15");
  await page.keyboard.press("Enter");
  await expect(from).toHaveText("Mi., 30. Dez. 2026, 09:15");
});

test("marks a period and begins its week on Monday", async ({ page }) => {
  await openSheet(page);
  await enterDate(control(page, "Von"), "10.2.2027");
  const to = control(page, "Bis");
  await to.click();
  const calendar = await calendarOf(to);
  await expect(calendar.locator("th").first()).toHaveText("Mo");
  await day(page, "12. Februar 2027").click();
  await to.click();
  await calendarOf(to);
  const look = (name: string) =>
    day(page, name).evaluate((one) => getComputedStyle(one).backgroundColor);
  expect(await look("11. Februar 2027")).toBe(await look("10. Februar 2027"));
  expect(await look("11. Februar 2027")).not.toBe(
    await look("9. Februar 2027"),
  );
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`opens from the bottom on a phone, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 375, height: 667 });
    const sheet = await openSheet(page);
    const deadline = control(page, "Deadline");
    await deadline.click();
    const calendar = await calendarOf(deadline);
    const box = (await calendar.boundingBox())!;
    expect(box.x).toBe(0);
    expect(box.width).toBe(375);
    expect(Math.round(box.y + box.height)).toBe(667);
    // The keyboard of a touch screen would cover the days.
    await expect(calendar).toBeFocused();
    const last = day(page, "28. Februar 2027");
    expect((await last.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    expect((await last.boundingBox())!.width).toBeGreaterThanOrEqual(44);
    await expect(calendar).toHaveCSS(
      "background-color",
      colorScheme === "light" ? "rgb(255, 255, 255)" : "rgb(31, 34, 40)",
    );
    await last.click();
    await expect(deadline).toHaveText("So., 28. Feb. 2027");

    // Beside the sheet of the calendar: it closes, the window below stays.
    await deadline.click();
    await calendarOf(deadline);
    await page.mouse.click(180, 5);
    await expect(calendar).toBeHidden();
    await expect(sheet).toBeVisible();
  });
}
