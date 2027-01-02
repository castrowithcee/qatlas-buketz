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
  // For a second what is typed continues what was typed there before.
  await expect(async () => {
    await keyboard.type(name);
    if ((await control.getAttribute("aria-expanded")) === "true") {
      await keyboard.press("Enter");
    }
    await expect(control).toHaveText(name, { timeout: 500 });
  }).toPass({ intervals: [1100] });
}

/** A person in an open list, whatever stands beside the name. */
export const personIn = (list: Locator, name: string) =>
  list
    .getByRole("option")
    .filter({ has: list.page().getByText(name, { exact: true }) });

/**
 * Chooses a person by name in a `Select` with people, or in what else opens such a list and says so with
 * `aria-expanded`. They are searched on the server.
 */
export async function choosePerson(control: Locator, name: string) {
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.click();
  const list = await listOf(control);
  await list.getByRole("searchbox").fill(name);
  // Where it stood before the answer, somebody else may stand after it.
  await expect(list.locator("[aria-busy=true]")).toHaveCount(0);
  await personIn(list, name).click();
  await expect(list).toBeHidden();
  await expect(control).toContainText(name);
}

/** The same with nothing but a keyboard. `typed` has to find that person first. */
export async function typePerson(
  control: Locator,
  name: string,
  typed = name.slice(0, 4),
) {
  await expect(control).toHaveAttribute("aria-expanded", "false");
  await control.focus();
  const { keyboard } = control.page();
  await keyboard.press("Enter");
  const list = await listOf(control);
  await expect(list.getByRole("searchbox")).toBeFocused();
  await keyboard.type(typed);
  // It waits for the first hit.
  await keyboard.press("Enter");
  await expect(list).toBeHidden();
  await expect(control).toBeFocused();
  await expect(control).toContainText(name);
}

/**
 * Adds a person or group from the list that a button opens, or an address that nobody has. By keyboard alone. `typed` has
 * to find that one first.
 */
export async function addPerson(button: Locator, typed: string) {
  await expect(button).toHaveAttribute("aria-expanded", "false");
  await button.focus();
  const { keyboard } = button.page();
  await keyboard.press("Enter");
  const list = await listOf(button);
  await expect(list.getByRole("searchbox")).toBeFocused();
  await keyboard.type(typed);
  // It waits for the first hit.
  await keyboard.press("Enter");
  await expect(list).toBeHidden();
}

const fieldList = (button: Locator) =>
  button.page().getByRole("listbox", { name: "Feld hinzufügen" });

/** Brings an empty field of a task to light, from the list below its button "Feld". */
export async function addTaskValue(button: Locator, name: string) {
  await button.click();
  await expect(fieldList(button)).toBeVisible();
  const search = button
    .page()
    .getByRole("searchbox", { name: "Feld hinzufügen durchsuchen" });
  if (await search.isVisible()) await search.fill(name);
  await fieldList(button).getByRole("option", { name, exact: true }).click();
}

/** The same with nothing but a keyboard. `typed` has to find that one first. */
export async function typeTaskValue(button: Locator, typed: string) {
  await button.focus();
  const { keyboard } = button.page();
  await keyboard.press("Enter");
  await expect(fieldList(button)).toBeVisible();
  // Letters typed before that go to the button and are lost.
  await expect(button).not.toBeFocused();
  await keyboard.type(typed);
  await keyboard.press("Enter");
  await expect(fieldList(button)).toBeHidden();
}
