import { expect, signInByForm, test } from "./fixtures";

test("signs in through the form", async ({ page, member }) => {
  await signInByForm(page, member);

  await expect(
    page.getByRole("heading", { level: 1, name: "Projekte" }),
  ).toBeVisible();
  await expect(
    page.getByRole("table", { name: "Projekte" }).getByRole("link", {
      name: member.project.name,
    }),
  ).toBeVisible();
});
