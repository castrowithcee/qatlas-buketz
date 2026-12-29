import { expect, type Locator } from "@playwright/test";

/** The calendar that belongs to a `DateField`, once it is open. */
export async function calendarOf(control: Locator): Promise<Locator> {
  await expect(control).toHaveAttribute("aria-expanded", "true");
  const id = await control.getAttribute("aria-controls");
  const calendar = control.page().locator(`[id="${id}"]`);
  // Its code is loaded when it opens for the first time.
  await expect(calendar.getByRole("grid")).toBeVisible();
  return calendar;
}

/** Types into a `DateField` what a person would, such as "24.2.2031", or the day as YYYY-MM-DD. */
export async function enterDate(control: Locator, text: string) {
  // Until the page is interactive a native input stands there.
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.click();
  const calendar = await calendarOf(control);
  const input = calendar.getByRole("textbox");
  await input.fill(text);
  await input.press("Enter");
  await expect(calendar).toBeHidden();
}
