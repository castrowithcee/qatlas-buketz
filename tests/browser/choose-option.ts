import { expect, type Locator } from "@playwright/test";

/** The list that belongs to a `Select`, once it is open. */
export async function listOf(control: Locator): Promise<Locator> {
  await expect(control).toHaveAttribute("aria-expanded", "true");
  const id = await control.getAttribute("aria-controls");
  const list = control.page().locator(`[id="${id}"]`);
  // Its code is loaded when it opens for the first time.
  await expect(list.getByRole("listbox")).toBeVisible();
  return list;
}

/** Without the search of its open list, whose name begins the same. */
const triggerOf = (control: Locator) =>
  control.and(control.page().getByRole("combobox"));

/** Chooses in a `Select` by the name of the entry. */
export async function chooseOption(select: Locator, name: string) {
  const control = triggerOf(select);
  // Until the page is interactive a native select stands there.
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.click();
  const list = await listOf(control);
  const search = list.getByRole("searchbox");
  // A long list only draws what is seen.
  if (await search.isVisible()) await search.fill(name);
  await list.getByRole("option", { name, exact: true }).click();
  await expect(list).toBeHidden();
}

/** The same with nothing but a keyboard. A short list takes what is typed at once, a longer one is searched. */
export async function typeOption(select: Locator, name: string) {
  const control = triggerOf(select);
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.focus();
  const { keyboard } = control.page();
  await keyboard.type(name);
  if ((await control.getAttribute("aria-expanded")) === "true") {
    await keyboard.press("Enter");
  }
  await expect(control).toHaveText(name);
}
