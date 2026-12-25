import { SERVICE_LABELS } from "../../src/lib/instance-overview/reasons";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

const external = "Diese Instanz wird außerhalb von Buketz gesichert";
const forget = `DELETE FROM app.instance_setting WHERE key = 'backup.external';`;

test("shows an instance admin the state of the instance", async ({
  page,
  member,
}) => {
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${member.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${member.userId}';
INSERT INTO app.instance_admin (user_id) VALUES ('${member.userId}');
${forget}`);
  try {
    await page.setViewportSize({ width: 375, height: 800 });
    await member.signIn();
    const states = page.getByRole("list", { name: "Zustand der Dienste" });
    const noOverflow = async () =>
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBe(0);

    await page.goto("/admin/uebersicht");
    await expect(states.getByRole("heading")).toContainText(
      Object.values(SERVICE_LABELS),
    );
    await noOverflow();

    await page.goto("/admin/einstellungen");
    const box = page.getByRole("checkbox", { name: external });
    await hydrated(box);
    await box.check();
    const section = page.locator("section", { has: box });
    await section.getByRole("button", { name: "Speichern" }).click();
    await expect(section.getByText("Gespeichert.")).toBeVisible();

    await goTo(page, "/admin/uebersicht");
    await expect(states).toContainText(`${external}.`);
    await noOverflow();
  } finally {
    sql(`${forget}
DELETE FROM app.instance_admin WHERE user_id = '${member.userId}';`);
  }
});

test("hides the overview from an ordinary member", async ({ page, member }) => {
  await member.signIn();
  const response = await page.goto("/admin/uebersicht");
  expect(response!.status()).toBe(404);
});
