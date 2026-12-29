import { listOf, chooseOption } from "./choose-option";
import {
  expect,
  goTo,
  hydrated,
  ownerWithTotp,
  reload,
  test,
} from "./fixtures";
import { saveMark, SCREENS } from "./save-mark";

for (const { screen, size } of SCREENS) {
  test(`creates an agent of the workspace and gives it a task on ${screen}`, async ({
    page,
    member,
  }) => {
    const run = member.workspace.name;
    const name = `Martina ${run}`;
    await ownerWithTotp(member.userId, member.workspace.id);
    const address = member.addTask(`Für ${run}`);
    await member.signIn();
    await page.setViewportSize(size);

    const settings = `/workspaces/${member.workspace.id}/einstellungen/agents`;
    await page.goto(settings);
    const create = page.getByRole("button", { name: "Agent", exact: true });
    await hydrated(create);
    await create.click();
    const sheet = page.getByRole("dialog", { name: "Agent anlegen" });
    await sheet.getByRole("textbox", { name: "Name" }).fill(name);
    await sheet.getByRole("textbox", { name: "Rolle" }).fill("Redaktion");
    await sheet.getByRole("button", { name: "Anlegen", exact: true }).click();
    await expect(sheet).toBeHidden();
    const listed = page.getByRole("list", { name: `Agent ${name}` });
    await expect(listed).toContainText("Verantwortlich: Browser");

    await goTo(page, `${member.project.path}/einstellungen/personen`);
    const role = page.getByRole("combobox", { name: "Rolle des Agent" });
    await chooseOption(role, "Bearbeiter");
    await page
      .getByRole("button", { name: "Agent hinzufügen", exact: true })
      .click();
    await expect(page.getByText("Agent hinzugefügt.")).toBeVisible();
    await expect(page.getByRole("list", { name: "Zugriff" })).toContainText(
      "Agent des Workspace",
    );

    await goTo(page, `${member.project.path}/einstellungen/agents`);
    const offer = page.getByRole("switch", { name: `${name} freigeben` });
    await hydrated(offer);
    await offer.click();
    await expect(offer).toHaveAttribute("aria-checked", "true");

    await goTo(page, address);
    const add = page
      .getByRole("main")
      .getByRole("button", { name: "Angabe", exact: true });
    await hydrated(add);
    await add.click();
    await page.getByRole("menuitem", { name: "Agent", exact: true }).click();
    const field = page.locator('[data-control="agent"]');
    const line = field.getByRole("button", { name: /^Agent/ });
    const list = await listOf(line);
    await expect(list.getByText("In diesem Projekt freigegeben")).toBeVisible();
    await expect(list.getByText("Deine Agents")).toHaveCount(0);
    await list.getByRole("option", { name }).click();
    await expect(saveMark(field)).toBeAttached();
    await reload(page);
    await expect(line).toContainText(`${name} des Workspace`);

    await page.goto(settings);
    await expect(listed).toContainText(member.project.name);
    await expect(listed).toContainText("Bearbeiter");
  });
}
