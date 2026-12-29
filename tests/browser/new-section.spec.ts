import { psql } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

for (const [device, use] of [
  ["a computer", { viewport: { width: 1280, height: 860 } }],
  ["a phone", { viewport: { width: 375, height: 667 }, hasTouch: true }],
] as const) {
  test.describe(`on ${device}`, () => {
    test.use(use);

    test("a section comes with a click, its name and Enter, or by leaving the line", async ({
      page,
      member,
    }) => {
      await member.signIn();
      await page.goto(member.project.path);
      const add = page.getByRole("button", { name: "Abschnitt", exact: true });
      const line = page.getByRole("textbox", { name: "Name des Abschnitts" });
      const heading = (name: string) =>
        page.getByRole("button", { name: `Aufgaben in „${name}“ anzeigen` });
      await hydrated(add);

      await add.click();
      await expect(line).toBeFocused();
      if (device === "a phone") {
        expect((await line.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.type("Einkauf");
      await page.keyboard.press("Enter");
      await expect(heading("Einkauf")).toBeVisible();
      await expect(line).toBeHidden();

      await add.click();
      await page.keyboard.type("Versand");
      await line.blur();
      await expect(heading("Versand")).toBeVisible();
      await expect(line).toBeHidden();

      await add.click();
      await page.keyboard.type("Nichts");
      await page.keyboard.press("Escape");
      await expect(line).toBeHidden();
      expect(
        psql(
          "postgres",
          `SELECT string_agg(name, ',' ORDER BY position) FROM app.project_section WHERE project_id = '${member.project.id}'`,
        ),
      ).toBe("Einkauf,Versand");
    });
  });
}
