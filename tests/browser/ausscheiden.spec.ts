import { randomUUID } from "node:crypto";
import { baseUrl, psql } from "../integration/stack";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

const TITLE = "Übergabe Halle 3";

for (const width of [375, 1280]) {
  test(`keeps the area of a removed member until they return, ${width} px`, async ({
    browser,
    page,
    member,
    colleague,
  }) => {
    const { workspace } = member;
    const ownerRole = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'owner')`;
    sql(`UPDATE app.workspace_member SET role_id = ${ownerRole}
 WHERE workspace_id = '${workspace.id}' AND user_id = '${colleague.userId}';
INSERT INTO app.auth_two_factor (secret, backup_codes, user_id, verified) VALUES ('s', 'b', '${colleague.userId}', true);
UPDATE app.auth_user SET two_factor_enabled = true WHERE id = '${colleague.userId}';`);
    const type = psql(
      "postgres",
      `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
    );
    await member.signIn();
    const headers = () => ({
      Origin: baseUrl,
      "Idempotency-Key": randomUUID(),
    });
    const created = await page.request.put(
      `/api/v1/workspaces/${workspace.id}/personal-area`,
      { headers: headers() },
    );
    expect(created.ok(), await created.text()).toBe(true);
    const area = (await created.json()) as { id: string };
    const written = await page.request.post(
      `/api/v1/personal-areas/${area.id}/pages`,
      { headers: headers(), data: { title: TITLE, type } },
    );
    expect(written.ok(), await written.text()).toBe(true);

    const context = await browser.newContext({
      baseURL: baseUrl,
      viewport: { width, height: 800 },
    });
    await colleague.signIn(context);
    const owner = await context.newPage();
    await owner.goto(`/workspaces/${workspace.id}/mitglieder`);
    const menu = owner.getByRole("button", {
      name: "Aktionen für Browser",
      exact: true,
    });
    await hydrated(menu);
    await menu.click();
    await owner.getByRole("menuitem", { name: "Entfernen…" }).click();
    const removal = owner.getByRole("dialog", { name: "Mitglied entfernen" });
    await expect(removal).toContainText(
      /wird am \d{1,2}\. \p{L}+ \d{4} gelöscht/u,
    );
    await removal.getByRole("button", { name: "Entfernen" }).click();
    await expect(owner.getByText("Mitglied entfernt.")).toBeVisible();

    await goTo(owner, `/workspaces/${workspace.id}/persoenliche-bereiche`);
    const former = owner
      .getByRole("listitem")
      .filter({ hasText: "Ausgeschieden am" });
    await expect(former).toContainText("Browser");
    const before = await former.innerText();
    const extend = former.getByRole("button", { name: /^Verlängern/ });
    await hydrated(extend);
    await extend.click();
    const sheet = owner.getByRole("dialog", { name: /^Frist verlängern/ });
    await sheet.getByRole("radio", { name: "60 Tage" }).check();
    await sheet.getByRole("button", { name: "Verlängern" }).click();
    await expect(owner.getByText("Frist verlängert.")).toBeVisible();
    await expect(extend).toBeFocused();
    await reload(owner);
    await expect(former).toBeVisible();
    expect(await former.innerText()).not.toBe(before);
    expect(
      await owner.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0);

    await goTo(owner, `/workspaces/${workspace.id}/mitglieder`);
    const invite = owner.getByRole("button", { name: "Einladen" });
    await hydrated(invite);
    await invite.click();
    const form = owner.getByRole("dialog", { name: "Einladen" });
    await form.getByLabel("E-Mail").fill(member.email);
    await form.getByRole("button", { name: "Einladen" }).click();
    await expect(form).toContainText("ist jetzt Mitglied");
    await context.close();

    await page.setViewportSize({ width, height: 800 });
    await goTo(page, `/workspaces/${workspace.id}/persoenlich/${area.id}`);
    await expect(page.getByRole("link", { name: TITLE }).first()).toBeVisible();

    // The workspace keeps an owner when the account of the colleague is removed.
    sql(`UPDATE app.workspace_member SET role_id = ${ownerRole}
 WHERE workspace_id = '${workspace.id}' AND user_id = '${member.userId}';`);
  });
}
