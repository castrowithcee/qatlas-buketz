import { expect, test } from "@playwright/test";

test.use({ viewport: { width: 375, height: 667 } });

test("offers source and licenses without a session, by keyboard", async ({
  page,
}) => {
  await page.goto("/anmelden");
  const entry = page.getByRole("link", { name: "Quellcode und Lizenzen" });
  await entry.focus();
  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("heading", { name: "Quellcode und Lizenzen" }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Quellcode", exact: true }),
  ).toHaveAttribute("href", /^https?:\/\//);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(375);

  const href = await page
    .getByRole("link", { name: "Hinweise der enthaltenen Bibliotheken" })
    .getAttribute("href");
  const notices = await page.request.get(href!);
  expect(notices.headers()["content-type"]).toBe("text/plain; charset=utf-8");
  const text = await notices.text();
  expect(text).toContain("react");
  expect(text).toContain("Geist");
});
