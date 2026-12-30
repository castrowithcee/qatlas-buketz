import { headers } from "./board";
import { expect, goTo, hydrated, test } from "./fixtures";

test("saves a base with its entries as a template and makes a new one of it", async ({
  page,
  member,
}) => {
  await member.signIn();
  const post = async (path: string, data: object) => {
    const response = await page.request.post(`/api/v1/${path}`, {
      headers: headers(),
      data,
    });
    expect(response.status(), await response.text()).toBe(201);
    return (await response.json()) as { id: string };
  };
  const workspace = `/workspaces/${member.workspace.id}`;
  // The name is its own at every run on one stack.
  const name = `Inventar ${member.userId.slice(0, 8)}`;
  // Whoever creates a base manages it.
  const base = await post(`workspaces/${member.workspace.id}/bases`, { name });
  const table = await post(`bases/${base.id}/tables`, { name: "Geräte" });
  const fields = await page.request.get(
    `/api/v1/bases/${base.id}/tables/${table.id}/fields`,
    { headers: headers() },
  );
  const [title] = ((await fields.json()) as { data: { id: string }[] }).data;
  await post(`bases/${base.id}/tables/${table.id}/entries`, {
    values: { [title!.id]: "Bohrmaschine" },
  });

  await page.goto(`${workspace}/bases/${base.id}`);
  const menu = page
    .getByRole("main")
    .getByRole("button", { name: `Aktionen für Base ${name}`, exact: true });
  await hydrated(menu);
  await menu.click();
  await page
    .getByRole("menuitem", { name: "Als Vorlage speichern", exact: true })
    .click();
  const sheet = page.getByRole("dialog");
  const entries = sheet.getByRole("checkbox", {
    name: "Einträge als Beispiele mitnehmen",
  });
  await expect(entries).not.toBeChecked();
  await entries.check();
  await sheet.getByRole("button", { name: "Speichern" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByText(`„${name}“ steht jetzt bei den Vorlagen.`),
  ).toBeVisible();

  await goTo(page, `${workspace}/bases`);
  const open = page.getByRole("button", {
    name: "Base aus Vorlage",
    exact: true,
  });
  await hydrated(open);
  await open.click();
  await sheet.getByRole("button", { name, exact: true }).click();
  await expect(sheet.getByRole("region", { name: "Vorschau" })).toContainText(
    "Mit 1 Eintrag als Beispiel",
  );
  await sheet.getByRole("button", { name: "Anlegen" }).click();
  await expect(
    page.getByRole("textbox", { name: "Name der Base" }),
  ).toBeFocused();
  await expect(page).not.toHaveURL(new RegExp(base.id));
  await expect(page.getByRole("main")).toContainText("Geräte");
  await expect(page.getByRole("main")).toContainText("Bohrmaschine");
});
