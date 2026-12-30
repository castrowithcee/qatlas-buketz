import { SERVICE_LABELS } from "../../src/lib/instance-overview/reasons";
import { expect, goTo, hydrated, sql, test } from "./fixtures";

const external = "Diese Instanz wird außerhalb von Qatlas One gesichert";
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
    const state = page.getByRole("region", { name: "Zustand" });
    const states = page.getByRole("list", { name: "Zustand der Dienste" });
    // A phone keeps the running services behind a button.
    const openServices = async () => {
      const toggle = state.getByRole("button", {
        name: /^(\d+ )?Dienste? /,
      });
      await hydrated(toggle);
      await toggle.click();
      await expect(states).toBeVisible();
    };
    const noOverflow = async () =>
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth -
            document.documentElement.clientWidth,
        ),
      ).toBe(0);

    await page.goto("/admin/uebersicht");
    await openServices();
    // The last backup has a tile of its own. The status is there for screen readers alone, maybe behind a space.
    for (const [service, label] of Object.entries(SERVICE_LABELS)) {
      if (service === "backup") continue;
      await expect(
        state.getByRole("heading", { name: new RegExp(`^${label} ?:`) }),
      ).toBeVisible();
    }
    await noOverflow();

    await page.goto("/admin/einstellungen");
    const box = page.getByRole("switch", {
      name: "Sicherung außerhalb von Qatlas One",
    });
    await hydrated(box);
    await box.click();
    await expect(box).toBeChecked();
    await expect(
      page.locator("li", { has: box }).getByText("Gespeichert."),
    ).toBeVisible();

    await goTo(page, "/admin/uebersicht");
    await expect(page.getByRole("main")).toContainText(`${external}.`);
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
