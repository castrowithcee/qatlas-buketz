import { expect, hydrated, test } from "./fixtures";

test("answers a refused form with the error page in the frame, and shows the form again", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto("/konto/tokens");
  const add = page.getByRole("button", { name: "Token", exact: true });
  await hydrated(add);
  await add.click();
  const name = page.getByRole("textbox", { name: /^Name/ });
  await name.fill(`Agent ${member.workspace.name}`);
  await page.route("**/konto/tokens", (route) =>
    route.request().method() === "POST"
      ? route.fulfill({
          status: 429,
          json: { error: "rate_limited", retryAfter: 1 },
        })
      : route.continue(),
  );
  await name.press("Enter");
  const main = page.getByRole("main");
  await expect(
    main.getByRole("heading", { name: "Etwas ist schiefgelaufen" }),
  ).toBeVisible();
  await expect(main).not.toContainText("rate_limited");
  await expect(page.getByRole("group", { name: "Seitenleiste" })).toBeVisible();

  await main.getByRole("button", { name: "Erneut versuchen" }).click();
  await add.click();
  await expect(name).toBeVisible();
  await expect(main.getByRole("alert")).toHaveCount(0);
});
