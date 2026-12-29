import { randomUUID } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { controlService, expect, goTo, reload, test } from "./fixtures";
import { restored, saveMark, SCREENS } from "./save-mark";

/** As an agent writes it, in a spelling that the editor itself would not choose. */
const WRITTEN = `Ziel
====

* [x] fertig
* [ ] offen

Name|Wert
-|:-:
EINS|1

<div class="x"><b>roh</b></div>

![Bild](https://example.com/bild.png)

:::callout
Kein Kasten
:::

Letzte __Zeile__`;

type Member = { project: { id: string; path: string } };

async function addTask(page: Page, { project }: Member, description: string) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/tasks`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Schreiben", description },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  type Task = { description: string; descriptionRevision: number };
  return {
    path: `${project.path}/aufgaben/${id}`,
    read: async () =>
      (await (await page.request.get(`/api/v1/tasks/${id}`)).json()) as Task,
  };
}

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Beschreibung", exact: true });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

/** Goes on at the end of the block with this text. */
async function writeAfter(page: Page, block: Locator, more: string) {
  await block.click();
  await page.keyboard.press("End");
  await page.keyboard.type(more);
}

test("leaves a description as it was written, and changes only the line that is written in", async ({
  page,
  member,
}) => {
  await member.signIn();
  const foreign: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("example.com")) foreign.push(request.url());
  });
  const { path, read } = await addTask(page, member, WRITTEN);
  await page.goto(path);
  await expect(field(page)).toContainText("Letzte Zeile");
  await expect(field(page)).toContainText(":::callout");
  await expect(field(page)).toContainText('<div class="x">');
  await expect(field(page).getByRole("checkbox")).toHaveCount(2);
  await saved(page);
  await field(page).getByText("Letzte").click();
  await page.getByRole("link", { name: "Schließen" }).click();
  await expect(field(page)).toHaveCount(0);
  expect(await read()).toMatchObject({
    description: WRITTEN,
    descriptionRevision: 0,
  });
  expect(foreign).toEqual([]);

  await goTo(page, path);
  await writeAfter(page, field(page).getByText("Letzte"), ", ergänzt");
  await expect
    .poll(async () => (await read()).description)
    .toContain("ergänzt");
  await saved(page);
  const { description } = await read();
  expect(description.slice(0, WRITTEN.indexOf("Letzte"))).toBe(
    WRITTEN.slice(0, WRITTEN.indexOf("Letzte")),
  );
});

test("shows two windows the same, and can be changed as Markdown", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, read } = await addTask(page, member, "Ein Anfang.");
  await page.goto(path);
  const other = await page.context().newPage();
  await other.goto(path);
  await expect(field(page)).toContainText("Ein Anfang.");
  await expect(field(other)).toContainText("Ein Anfang.");

  await writeAfter(page, field(page).getByText("Ein Anfang."), " Von links.");
  await expect(field(other)).toContainText("Von links.");
  await writeAfter(
    other,
    field(other).getByText("Von links."),
    "\nVon rechts.",
  );
  await expect(field(page)).toContainText("Von rechts.");
  await saved(page);
  await saved(other);
  expect((await read()).description).toBe(
    "Ein Anfang. Von links.\n\nVon rechts.",
  );

  await page.getByRole("button", { name: "Als Markdown bearbeiten" }).click();
  const markdown = page.getByRole("textbox", {
    name: "Beschreibung (Markdown)",
  });
  await expect(markdown).toHaveValue("Ein Anfang. Von links.\n\nVon rechts.");
  await expect(markdown).toBeFocused();
  // What is written meanwhile stays.
  await writeAfter(other, field(other).getByText("Von rechts."), " Zuletzt.");
  await expect
    .poll(async () => (await read()).description)
    .toContain("Zuletzt.");
  await markdown.fill("**Ein Anfang.** Von links.\n\nVon rechts.");
  await page.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(field(page).getByText("Zuletzt.")).toBeVisible();
  await expect(field(other).locator("strong")).toHaveText("Ein Anfang.");
  expect((await read()).description).toBe(
    "**Ein Anfang.** Von links.\n\nVon rechts. Zuletzt.",
  );
});

for (const { screen, size } of SCREENS) {
  test(`loses nothing without a connection, not even with a reload, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    const service = await controlService(page.context());
    await member.signIn();
    const { path, read } = await addTask(page, member, "Anfang.");
    await page.goto(path);
    await expect(field(page)).toContainText("Anfang.");
    await saved(page);

    await service.take();
    await writeAfter(
      page,
      field(page).getByText("Anfang."),
      " Ohne Verbindung.",
    );
    await expect(saveMark(page, "local")).toBeAttached();
    await expect(page.getByText(/Du kannst weiterschreiben/)).toBeVisible();
    expect((await read()).description).toBe("Anfang.");

    await reload(page);
    await expect(page.getByText(/gerade nicht schreiben/)).toBeVisible();
    await expect(saveMark(page, "local")).toBeAttached();
    service.giveBack();
    // The next try may be half a minute away.
    await expect(restored(page)).toBeVisible({ timeout: 45_000 });
    await expect(field(page)).toContainText("Anfang. Ohne Verbindung.", {
      timeout: 45_000,
    });
    await saved(page);
    expect((await read()).description).toBe("Anfang. Ohne Verbindung.");
  });
}

test("keeps what is written in a task that somebody deletes, until it is back", async ({
  page,
  member,
}) => {
  const service = await controlService(page.context());
  await member.signIn();
  const title = `Aufgabe ${member.workspace.name}`;
  await page.goto(member.addTask(title));
  await expect(field(page)).toBeVisible();
  await saved(page);
  await service.take();
  await field(page).click();
  await page.keyboard.type("Halb fertig");
  await expect(saveMark(page, "local")).toBeAttached();

  member.deleteTask(title);
  await expect(page.getByText("Diese Aufgabe wurde gelöscht.")).toBeVisible();
  await expect(field(page)).toHaveText("Halb fertig");
  await expect(field(page)).toHaveAttribute("contenteditable", "false");
  service.giveBack();
  await page.getByRole("button", { name: "Wiederherstellen" }).click();
  // The next try may be half a minute away.
  await expect(saveMark(page)).toBeAttached({
    timeout: 45_000,
  });
  await expect(field(page)).toHaveText("Halb fertig");
  await expect(field(page)).toHaveAttribute("contenteditable", "true");
  await reload(page);
  await expect(field(page)).toHaveText("Halb fertig");
});

for (const width of [375, 1280]) {
  test(`adds a link in a comment without sending it at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    await page.goto(member.addTask("Verweisen"));
    const comment = page.getByRole("textbox", { name: "Neuer Kommentar" });
    await expect(comment).toHaveAttribute("contenteditable", "true");
    await comment.pressSequentially("Siehe hier");
    for (let n = 0; n < 4; n++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("textbox", { name: "Adresse" }).fill("example.org");
    await page.keyboard.press("Enter");
    await expect(comment.getByRole("link", { name: "hier" })).toBeVisible();
    await expect(page.getByText("Noch keine Kommentare.")).toBeVisible();
    await page.getByRole("button", { name: "Senden", exact: true }).click();
    await expect(comment).toHaveText("");
    await expect(
      page.getByRole("listitem").getByRole("link", { name: "hier" }),
    ).toHaveAttribute("href", "https://example.org");
  });
}
