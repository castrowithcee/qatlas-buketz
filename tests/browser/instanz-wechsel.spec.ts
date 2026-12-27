import type { Page } from "@playwright/test";
import { expect, goTo, hydrated, type Member, sql, test } from "./fixtures";

// Another file may leave the stack with a trouble, which only changes the name of the link.
const INSTANCE = /^Instanz( ?, Störung)?$/;
const SWITCH = "Zwischen Arbeiten und Instanz wechseln";

function makeAdmin({ userId }: Member) {
  sql(`INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${userId}';
INSERT INTO app.instance_admin (user_id) VALUES ('${userId}');`);
}
const dropAdmin = ({ userId }: Member) =>
  sql(`DELETE FROM app.instance_admin WHERE user_id = '${userId}';`);

const at = (page: Page, address: string) =>
  expect
    .poll(() => {
      const url = new URL(page.url());
      return url.pathname + url.search;
    })
    .toBe(address);

/** With the keyboard, once the link knows where the other area was left. */
async function follow(page: Page, name: string | RegExp, address: string) {
  const link = page.getByRole("link", { name, exact: true });
  await expect(link).toHaveAttribute("href", address);
  await hydrated(link);
  await link.focus();
  await page.keyboard.press("Enter");
  await at(page, address);
}

test("changes between working and the instance on a desktop", async ({
  page,
  member,
}) => {
  makeAdmin(member);
  try {
    const instance = "/admin/konten?suche=wechsel";
    const work = "/hinweise?probe=rechner";
    await page.setViewportSize({ width: 1280, height: 800 });
    await member.signIn();
    const modes = page.getByRole("group", { name: SWITCH });

    await page.goto(instance);
    await expect(modes.getByRole("link", { name: INSTANCE })).toHaveAttribute(
      "aria-current",
      "true",
    );
    await hydrated(modes.getByRole("link", { name: INSTANCE }));
    await goTo(page, work);
    await expect(modes.getByRole("link", { name: "Arbeiten" })).toHaveAttribute(
      "aria-current",
      "true",
    );

    await follow(page, INSTANCE, instance);
    await follow(page, "Arbeiten", work);

    const collapse = page.getByRole("button", {
      name: "Seitenleiste einklappen",
    });
    await hydrated(collapse);
    await collapse.click();
    await expect(modes).toBeHidden();
    await follow(page, /^Zur Instanzverwaltung(, Störung)?$/, instance);
    await follow(page, "Zurück zum Arbeiten", work);
  } finally {
    dropAdmin(member);
  }
});

test("changes between working and the instance on a phone", async ({
  page,
  member,
}) => {
  makeAdmin(member);
  try {
    const instance = "/admin/protokoll?art=locked";
    const work = "/hinweise?probe=handy";
    await page.setViewportSize({ width: 375, height: 800 });
    await member.signIn();
    const bar = page.getByRole("list", { name: "Menüleiste" });

    await page.goto(instance);
    await expect(bar.getByRole("link")).toHaveText([
      "Übersicht",
      "Konten",
      "Protokoll",
      "Arbeiten",
    ]);
    await hydrated(bar.getByRole("link", { name: "Arbeiten" }));
    await goTo(page, work);
    await follow(page, INSTANCE, instance);

    const more = bar.getByRole("button", { name: /^Mehr/ });
    await hydrated(more);
    await more.click();
    const sheet = page.getByRole("dialog", { name: "Mehr" });
    for (const name of [
      "Workspaces",
      "Schutz der Anmeldung",
      "Virenscan",
      "Einstellungen",
    ]) {
      await expect(
        sheet.getByRole("link", { name, exact: true }),
      ).toBeVisible();
    }
    await sheet.getByRole("link", { name: "Virenscan" }).click();
    await at(page, "/admin/virenscan");
    await expect(sheet).toBeHidden();

    await follow(page, "Arbeiten", work);
    await follow(page, INSTANCE, "/admin/virenscan");
  } finally {
    dropAdmin(member);
  }
});

test("keeps an instance admin without a workspace in the instance", async ({
  page,
  member,
}) => {
  makeAdmin(member);
  try {
    sql(`DELETE FROM app.workspace_member WHERE user_id = '${member.userId}';`);
    await page.setViewportSize({ width: 1280, height: 800 });
    await member.signIn();
    await page.goto("/");
    await at(page, "/admin/uebersicht");
    const sidebar = page.getByRole("group", { name: "Seitenleiste" });
    await expect(sidebar.getByRole("link", { name: "Konten" })).toBeVisible();
    await expect(page.getByRole("group", { name: SWITCH })).toHaveCount(0);

    await goTo(page, "/admin/protokoll?art=locked");
    await hydrated(sidebar.getByRole("link", { name: "Konten" }));
    await goTo(page, "/konto");
    await follow(page, "Zurück zur Instanz", "/admin/protokoll?art=locked");
  } finally {
    dropAdmin(member);
  }
});
