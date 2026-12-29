import { randomUUID } from "node:crypto";
import { listOf } from "./choose-option";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

for (const { screen, size } of SCREENS) {
  test(`gives a task to an agent, filters and groups by it on ${screen}`, async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const agentId = randomUUID();
    const label = `Helfer ${run} (Browser)`;
    // Without a token it can be chosen all the same.
    sql(
      `INSERT INTO app.agent (id, user_id, name) VALUES ('${agentId}', '${member.userId}', 'Helfer ${run}');`,
    );
    const address = member.addTask(`Mit ${run}`);
    member.addTask(`Ohne ${run}`);
    await member.signIn();
    await page.setViewportSize(size);
    await page.goto(address);

    const add = page
      .getByRole("main")
      .getByRole("button", { name: "Angabe", exact: true });
    await hydrated(add);
    await add.click();
    await page.getByRole("menuitem", { name: "Agent", exact: true }).click();
    const field = page.locator('[data-control="agent"]');
    const line = field.getByRole("button", { name: /^Agent/ });
    const list = await listOf(line);
    await expect(list.getByText("Deine Agents")).toBeVisible();
    await expect(list.getByRole("option")).toHaveCount(2);
    await expect(
      list.getByRole("option", { name: "Agent anlegen" }),
    ).toBeVisible();
    const offered = list.getByRole("option", { name: `Helfer ${run}` });
    await expect(offered).toContainText("Noch nicht verbunden");
    await offered.click();
    await expect(saveMark(field)).toBeAttached();
    await reload(page);
    await expect(line).toContainText(`Helfer ${run} für Browser`);

    const withAgent = page
      .getByRole("main")
      .getByRole("link", { name: `Mit ${run}` });
    const without = page
      .getByRole("main")
      .getByRole("link", { name: `Ohne ${run}` });

    await goTo(page, member.project.path);
    await expect(without).toBeVisible();
    const trigger = page
      .getByRole("button", { name: /^Filter\s*\d*$/ })
      .first();
    await hydrated(trigger);
    await trigger.click();
    await page.getByRole("menuitem", { name: /^Agent/ }).click();
    const menu = page.getByRole("menu", { name: "Filter: Agent" });
    await menu
      .getByRole("menuitemcheckbox", { name: label, exact: true })
      .click();
    await expect
      .poll(() => new URL(page.url()).searchParams.get("agent"))
      .toBe(agentId);
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(without).toBeHidden();
    await expect(withAgent).toBeVisible();

    await goTo(page, `${member.project.path}?gruppe=agent`);
    for (const name of [label, "Ohne Agent"]) {
      await expect(
        page.getByRole("main").getByRole("heading", { name }),
      ).toBeVisible();
    }
    await expect(withAgent).toBeVisible();
    await expect(without).toBeVisible();
  });
}
