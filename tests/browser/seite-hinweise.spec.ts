import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, goTo, reload, test, type Member } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });

async function addPage(page: Page, { project }: Member) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Hinweise", content: "Anfang." },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return {
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
  };
}

const KINDS = [
  ["Information", "note", "blue"],
  ["Bestätigung", "success", "green"],
  ["Warnung", "warning", "yellow"],
  ["Kritisch", "danger", "red"],
] as const;

for (const { screen, size } of SCREENS) {
  test(`adds each callout by name and changes kind and colour on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    await member.signIn();
    const { path, markdown } = await addPage(page, member);
    await goTo(page, path);
    await expect(field(page)).toContainText("Anfang.");
    const { keyboard } = page;
    const mod = (await page.evaluate(() => /Mac/.test(navigator.platform)))
      ? "Meta"
      : "Control";
    await field(page).getByText("Anfang.").click();
    await keyboard.press("End");
    await keyboard.press("Enter");

    const callouts = field(page).locator("aside");
    for (const [index, [name, kind, tone]] of KINDS.entries()) {
      await keyboard.type(`/${name}`);
      await expect(
        page.getByRole("option", { name, selected: true }),
      ).toBeVisible();
      await keyboard.press("Enter");
      await expect(callouts).toHaveCount(index + 1);
      await expect(callouts.nth(index)).toHaveAttribute("data-kind", kind);
      await expect(callouts.nth(index)).toHaveAttribute("data-tone", tone);
      await keyboard.type(`Text ${index}`);
      await keyboard.press(`${mod}+Enter`);
    }

    const first = callouts.first();
    const icon = first.getByRole("button", { name: /Art und Farbe ändern/ });
    await icon.click();
    await page.getByRole("menuitemradio", { name: "Kritisch" }).click();
    await expect(first).toHaveAttribute("data-kind", "danger");
    await expect(first).toHaveAttribute("data-tone", "red");

    await icon.click();
    await page.getByRole("menuitem", { name: "Andere Farbe" }).click();
    await page.getByRole("menuitemradio", { name: "Violett" }).click();
    await expect(first).toHaveAttribute("data-tone", "purple");

    await expect(saveMark(page)).toBeAttached();
    await expect
      .poll(markdown)
      .toMatch(/:::callout\{#\w+ kind="danger" color="purple"\}\nText 0\n:::/);

    await reload(page);
    await expect(callouts).toHaveCount(KINDS.length);
    await expect(first).toHaveAttribute("data-tone", "purple");

    await icon.click();
    await page.getByRole("menuitem", { name: "Löschen" }).click();
    await expect(callouts).toHaveCount(KINDS.length - 1);
  });
}
