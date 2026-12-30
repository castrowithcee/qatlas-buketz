import { expect } from "@playwright/test";
import { chooseOption } from "./choose-option";
import { componentTest } from "./component-page";

const test = componentTest("tests/browser/field-error-page.tsx", (page) =>
  expect(page.getByRole("combobox", { name: "Ort" })).toBeVisible(),
);

test.use({ viewport: { width: 390, height: 700 } });

test("says at each field what is missing, by keyboard and in forced colors", async ({
  page,
}) => {
  await page.emulateMedia({ forcedColors: "active" });
  const email = page.getByRole("textbox", { name: "E-Mail" });
  const days = page.getByRole("spinbutton", { name: "Tage" });
  await page.getByRole("button", { name: "Senden" }).focus();
  await page.keyboard.press("Enter");

  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute("aria-invalid", "true");
  await expect(email).toHaveAccessibleDescription("Bitte ausfüllen");
  await expect(days).toHaveAccessibleDescription("Höchstens 90");
  await expect(page.getByRole("alert")).toHaveCount(4);
  for (const alert of await page.getByRole("alert").all()) {
    await expect(alert).toBeVisible();
  }
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);

  await page.keyboard.type("ada@");
  await expect(email).toHaveAccessibleDescription(
    "Das ist keine E-Mail-Adresse",
  );
  await page.keyboard.type("example.org");
  await expect(email).not.toHaveAttribute("aria-invalid");
  await expect(page.getByRole("alert")).toHaveCount(3);

  await page.keyboard.press("Tab");
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("30");
  await chooseOption(page.getByRole("combobox", { name: "Ort" }), "Aachen");
  await page.getByRole("textbox", { name: "Grund" }).fill("Test");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.getByRole("textbox", { name: "Grund" }).press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.locator("output")).toHaveText("gesendet");
  // Emptied after sending, which nobody has to be told.
  await expect(email).toHaveValue("");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("takes what is typed after a refusal, and says nothing about the field that is empty again", async ({
  page,
}) => {
  const name = page.getByRole("textbox", { name: "Name" });
  await name.press("Enter");
  await expect(name).toHaveAccessibleDescription("Bitte ausfüllen");
  await page.keyboard.type("Neu");
  await expect(name).toHaveValue("Neu");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByText("Angelegt: Neu")).toBeVisible();
  await expect(name).toHaveValue("");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(name).not.toHaveAttribute("aria-invalid");
});
