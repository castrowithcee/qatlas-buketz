import { randomUUID } from "node:crypto";
import { devices, type Page } from "@playwright/test";
import { createApiTokenValue } from "../../src/lib/tokens/token";
import { baseUrl, psql } from "../integration/stack";
import {
  addPage as addByButton,
  controlService,
  expect,
  goTo,
  hydrated,
  newPageButton,
  reload,
  test,
} from "./fixtures";
import { restored, saveMark, SCREENS } from "./save-mark";

type Member = {
  userId: string;
  project: { id: string; path: string };
  workspace: { id: string };
};

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) => expect(saveMark(page)).toBeAttached();

/** Adds a page to the project of the member and returns the addresses of page and content. */
async function addPage(
  page: Page,
  { project, workspace }: Member,
  content: string,
) {
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Schreiben", type, content },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  return {
    id,
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
  };
}

/** Goes on at the end of the block with this text. */
async function writeAfter(page: Page, text: string, more: string) {
  await field(page).getByText(text).click();
  await page.keyboard.press("End");
  await page.keyboard.type(more);
}

/** The key for shortcuts on the system that the browser says it runs on. */
const modifier = async (page: Page) =>
  (await page.evaluate(() => /Mac/.test(navigator.platform)))
    ? "Meta"
    : "Control";

/** The content without the IDs of its blocks. */
const withoutIds = (markdown: string) =>
  markdown.replace(/#[a-z0-9]{12}\b/g, "#id");

test("writes at once on a page, and two windows see the same", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, markdown } = await addPage(
    page,
    member,
    "# Erster Teil\n\nEin Anfang.",
  );
  await page.goto(path);
  const other = await page.context().newPage();
  await other.goto(path);
  await expect(field(page)).toContainText("Ein Anfang.");
  await expect(field(other)).toContainText("Ein Anfang.");

  await writeAfter(page, "Ein Anfang.", " Von links.");
  await expect(field(other)).toContainText("Von links.");
  await writeAfter(other, "Von links.", "\nVon rechts.");
  await expect(field(page)).toContainText("Von rechts.");
  await saved(page);
  await saved(other);
  expect(await markdown()).toBe(
    "# Erster Teil\n\nEin Anfang. Von links.\n\nVon rechts.\n",
  );

  // Undo takes back only what was written here.
  await other.keyboard.press(`${await modifier(other)}+z`);
  await expect(field(page)).not.toContainText("Von rechts.");
  await expect(field(page)).toContainText("Von links.");
});

for (const { screen, size } of SCREENS) {
  test(`loses nothing without a connection, not even with a reload, on ${screen}`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize(size);
    const service = await controlService(page.context());
    await member.signIn();
    const { path, markdown } = await addPage(page, member, "Anfang.");
    await page.goto(path);
    await expect(field(page)).toContainText("Anfang.");
    await saved(page);

    await service.take();
    await writeAfter(page, "Anfang.", " Ohne Verbindung geschrieben.");
    await expect(saveMark(page, "local")).toBeAttached();
    await expect(page.getByText(/Du kannst weiterschreiben/)).toBeVisible();
    expect(await markdown()).toBe("Anfang.\n");

    await reload(page);
    await expect(page.getByText(/gerade nicht schreiben/)).toBeVisible();
    await expect(saveMark(page, "local")).toBeAttached();
    await expect(page.getByText("Anfang.", { exact: true })).toBeVisible();

    service.giveBack();
    // The next try may be half a minute away.
    await expect(restored(page)).toBeVisible({ timeout: 45_000 });
    await expect(field(page)).toContainText(
      "Anfang. Ohne Verbindung geschrieben.",
      { timeout: 45_000 },
    );
    await saved(page);
    expect(await markdown()).toBe("Anfang. Ohne Verbindung geschrieben.\n");
  });
}

test("shows the title of another page only to those who see it", async ({
  page,
  member,
}) => {
  await member.signIn();
  const target = await addPage(page, member, "Ziel.");
  const id = target.path.split("/").at(-1)!;
  const { path } = await addPage(page, member, `Siehe :ref[x]{page="${id}"}.`);
  await page.goto(path);
  await expect(field(page)).toContainText("Siehe Schreiben.");
});

test("offers what was not stored when the right to edit ends", async ({
  page,
  member,
}) => {
  const service = await controlService(page.context());
  await member.signIn();
  const { path, markdown } = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await expect(field(page)).toContainText("Anfang.");
  await saved(page);
  await service.take();
  await writeAfter(page, "Anfang.", " Zu spät.");
  await expect(saveMark(page, "local")).toBeAttached();
  psql(
    "postgres",
    `UPDATE app.place_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_viewer') WHERE user_id = '${member.userId}'`,
  );
  service.giveBack();
  const offer = page.getByRole("dialog", { name: "Nicht gespeicherter Text" });
  // The next try may be half a minute away.
  await expect(offer.getByLabel("Dein Text")).toHaveValue(/Zu spät\./, {
    timeout: 45_000,
  });
  await offer.getByRole("button", { name: "Schließen" }).click();
  await offer.getByRole("button", { name: "Text verwerfen" }).click();
  await expect(offer).toBeHidden();
  await expect(field(page)).toBeHidden();
  await expect(
    page.getByText("Du darfst diese Seite nur noch lesen."),
  ).toHaveCount(1);
  await expect(page.getByText("Anfang.", { exact: true })).toBeVisible();
  expect(await markdown()).toBe("Anfang.\n");
});

test("writes a page with every block with the keyboard alone", async ({
  page,
  member,
}) => {
  await member.signIn();
  const { path, markdown } = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await expect(field(page)).toContainText("Anfang.");
  const { keyboard } = page;
  const mod = await modifier(page);
  const leave = () => keyboard.press(`${mod}+Enter`);
  /** Looks for a block and takes the first one that fits. */
  const insert = async (name: string, found: string) => {
    await keyboard.type(`/${name}`);
    await expect(
      page.getByRole("option", { name: found, selected: true }),
    ).toBeVisible();
    await keyboard.press("Enter");
    await expect(page.getByRole("listbox")).toBeHidden();
  };

  await field(page).focus();
  await keyboard.press("End");
  await keyboard.type("\n# Titel\nEin ");
  await keyboard.press(`${mod}+b`);
  await keyboard.type("fettes");
  await keyboard.press(`${mod}+b`);
  await keyboard.type(" Wort.\n- Punkt\n\n1. Erstens\n\n[ ] Offen\n\n");
  await keyboard.type("> Zitat\n\n```js\nx = 1");
  await leave();
  await insert("tab", "Tabelle");
  for (const cell of ["A", "B", "1"]) {
    await keyboard.type(cell);
    await keyboard.press("Tab");
  }
  await keyboard.type("2");
  await leave();
  await insert("hinw", "Hinweis");
  await keyboard.type("Achtung");
  await leave();
  await insert("aufk", "Aufklappbarer Abschnitt");
  await keyboard.type("Mehr\nInhalt");
  await leave();
  await insert("spal", "Spalten");
  await keyboard.type("links");
  await keyboard.press("ArrowRight");
  await keyboard.type("rechts");
  await leave();
  await insert("trenn", "Trenner");
  await keyboard.type("Ende");
  // The menu of the block, and the bar for text.
  await keyboard.press(`${mod}+/`);
  await expect(page.getByRole("menu", { name: "Absatz" })).toBeVisible();
  await keyboard.press("Escape");
  await keyboard.press("Shift+Home");
  await keyboard.press("Alt+F10");
  await expect(
    page.getByRole("button", { name: /^Umwandeln in/ }),
  ).toBeFocused();
  await keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "Fett" })).toBeFocused();
  await keyboard.press("ArrowRight");
  await keyboard.press("Enter");
  await keyboard.press("Escape");
  await expect(field(page)).toBeFocused();
  await saved(page);

  expect(withoutIds(await markdown())).toBe(`Anfang.

# Titel

Ein **fettes** Wort.

- Punkt

1. Erstens

- [ ] Offen

> Zitat

\`\`\`js
x = 1
\`\`\`

| A | B |
| --- | --- |
| 1 | 2 |

:::callout{#id kind="note"}
Achtung
:::

:::details[Mehr]{#id}
Inhalt
:::

::::columns{#id}
:::column
links
:::

:::column
rechts
:::
::::

---

*Ende*
`);
});

test("moves a block by dragging it at its handle", async ({ page, member }) => {
  await member.signIn();
  const { path, markdown } = await addPage(
    page,
    member,
    "Eins.\n\nZwei.\n\nDrei.",
  );
  await page.goto(path);
  const block = (text: string) => field(page).getByText(text);
  await block("Eins.").hover();
  const handle = page.getByRole("button", {
    name: "Baustein verschieben oder ändern",
  });
  const from = (await handle.boundingBox())!;
  const to = (await block("Drei.").boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 5 });
  await page.mouse.move(to.x + 20, to.y + to.height - 4, { steps: 3 });
  await expect(page.locator("[data-drag-line]")).toBeVisible();
  await page.mouse.up();
  await expect(field(page)).toHaveText(/Zwei\.\s*Drei\.\s*Eins\./);
  await saved(page);
  expect(await markdown()).toBe("Zwei.\n\nDrei.\n\nEins.\n");

  // A click without a way opens the menu, which moves it, too.
  await block("Eins.").hover();
  await handle.click();
  await page.getByRole("menuitem", { name: "Nach oben verschieben" }).click();
  await expect(field(page)).toBeFocused();
  await saved(page);
  expect(await markdown()).toBe("Zwei.\n\nEins.\n\nDrei.\n");
});

test("pastes from a web page and from Word", async ({ page, member }) => {
  await member.signIn();
  const { path, markdown } = await addPage(page, member, "Anfang.");
  await page.goto(path);
  await writeAfter(page, "Anfang.", "\n");
  const paste = (html: string) =>
    field(page).evaluate((element, value) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/html", value);
      clipboardData.setData("text/plain", "ohne Form");
      const init = { clipboardData, bubbles: true, cancelable: true };
      element.dispatchEvent(new ClipboardEvent("paste", init));
    }, html);

  await paste(
    `<div style="color:red"><h2>Titel</h2><p>Ein <b>Wort</b> <img src="https://example.org/a.png" alt="Bild"></p>
     <table><tr><th colspan="2">Kopf</th></tr><tr><td>a</td><td>b</td></tr></table></div><p>Danach</p>`,
  );
  await expect(
    page.getByText(/Fremde Bilder werden nicht übernommen/),
  ).toBeVisible();
  const item = (level: number, text: string) =>
    `<p class=MsoListParagraph style='mso-list:l0 level${level} lfo1'><span style='mso-list:Ignore'>·<span>&nbsp;</span></span>${text}<o:p></o:p></p>`;
  await page.keyboard.press("Enter");
  await paste(
    `<html xmlns:o="urn:schemas-microsoft-com:office:office"><body>${item(1, "eins")}${item(2, "innen")}${item(1, "zwei")}</body></html>`,
  );
  await saved(page);
  expect(await markdown()).toBe(`Anfang.

## Titel

Ein **Wort** [Bild](https://example.org/a.png)

| Kopf |  |
| --- | --- |
| a | b |

Danach

- eins
  - innen
- zwei
`);
});

test.describe("on a phone", () => {
  test.use({
    viewport: devices["iPhone 13"].viewport,
    isMobile: true,
    hasTouch: true,
  });

  test("inserts, formats, moves and undoes with the bar and its sheets", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const { path, markdown } = await addPage(page, member, "Eins.\n\nZwei.");
    await page.goto(path);
    const bar = page.getByRole("toolbar", { name: "Seite bearbeiten" });
    const tool = (name: string) => bar.getByRole("button", { name });
    await expect(field(page)).toContainText("Zwei.");
    await expect(bar).toBeHidden();
    await field(page).getByText("Zwei.").tap();
    await expect(bar).toBeVisible();
    await page.keyboard.press("End");

    // Neither the navigation nor a tool is hidden or too small.
    const nav = page.getByRole("navigation", { name: "Hauptnavigation" });
    const barBox = (await bar.boundingBox())!;
    const navBox = (await nav.boundingBox())!;
    expect(barBox.y + barBox.height).toBeLessThanOrEqual(navBox.y + 1);
    for (const button of await bar.getByRole("button").all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
      expect(box.x + box.width).toBeLessThanOrEqual(barBox.width + 1);
    }

    await tool("Einfügen").tap();
    const insert = page.getByRole("dialog", { name: "Baustein einfügen" });
    await insert.getByRole("searchbox", { name: "Baustein suchen" }).tap();
    await page.keyboard.type("hinw");
    await insert.getByRole("menuitem", { name: "Hinweis" }).tap();
    await expect(insert).toBeHidden();
    await expect(field(page)).toBeFocused();
    await page.keyboard.type("Achtung");

    await page.keyboard.press("Shift+Home");
    await expect(page.getByRole("toolbar")).toHaveCount(1);
    await tool("Format").tap();
    const format = page.getByRole("dialog", { name: "Format" });
    const bold = format.getByRole("button", { name: "Fett" });
    await bold.tap();
    await expect(bold).toHaveAttribute("aria-pressed", "true");
    await format.getByRole("button", { name: "Fertig" }).tap();
    await expect(field(page)).toBeFocused();

    await tool("Baustein").tap();
    await page
      .getByRole("menuitem", { name: "Umgebender Baustein: Hinweis" })
      .tap();
    await page
      .getByRole("dialog", { name: "Hinweis" })
      .getByRole("menuitem", { name: "Nach oben verschieben" })
      .tap();
    await expect(field(page)).toHaveText(/Eins\.\s*.*Achtung\s*Zwei\./s);
    await tool("Rückgängig").tap();
    await expect(field(page)).toHaveText(/Zwei\.\s*.*Achtung/s);
    await tool("Wiederholen").tap();
    await expect(field(page)).toHaveText(/Achtung\s*Zwei\./s);
    await expect(field(page)).toBeFocused();
    await saved(page);
    expect(withoutIds(await markdown())).toBe(
      'Eins.\n\n:::callout{#id kind="note"}\n**Achtung**\n:::\n\nZwei.\n',
    );
  });

  test("stays where it was when a sheet closes", async ({ page, member }) => {
    await member.signIn();
    const lines = Array.from({ length: 60 }, (_, n) => `Zeile ${n}.`);
    const { path } = await addPage(page, member, lines.join("\n\n"));
    await page.goto(path);
    const line = field(page).getByText("Zeile 40.");
    await line.tap();
    const top = async () => Math.round((await line.boundingBox())!.y);
    const before = await top();
    await page.getByRole("button", { name: "Einfügen", exact: true }).tap();
    const sheet = page.getByRole("dialog", { name: "Baustein einfügen" });
    await sheet.getByRole("button", { name: "Schließen" }).tap();
    await expect(sheet).toBeHidden();
    await expect(field(page)).toBeFocused();
    expect(await top()).toBe(before);
  });

  test("stacks columns and scrolls a wide table in itself", async ({
    page,
    member,
  }) => {
    await member.signIn();
    const wide = Array.from({ length: 8 }, (_, at) => `Spalte ${at + 1}`);
    const { path } = await addPage(
      page,
      member,
      `::::columns
:::column
links
:::

:::column
rechts
:::
::::

| ${wide.join(" | ")} |
| ${wide.map(() => "---").join(" | ")} |
| ${wide.join(" | ")} |
`,
    );
    await page.goto(path);
    const left = (await field(page).getByText("links").boundingBox())!;
    const right = (await field(page).getByText("rechts").boundingBox())!;
    expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
    expect(right.x).toBe(left.x);
    const tooWide = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((box) => box.scrollWidth > box.clientWidth);
    expect(await tooWide('.ProseMirror [data-block="table"]')).toBe(true);
    expect(await tooWide("html")).toBe(false);
  });
});

test("shows the cursor of another and what an agent writes", async ({
  page,
  member,
  request,
}) => {
  await member.signIn();
  const { id, path } = await addPage(page, member, "Ein Anfang.");
  await page.goto(path);
  const other = await page.context().newPage();
  await other.goto(path);
  await field(other).getByText("Ein Anfang.").click();
  await expect(field(page).locator(".remote-cursor")).toHaveCount(1);
  await expect(page.getByText("Auch hier: 1")).toBeVisible();

  const token = createApiTokenValue();
  psql(
    "postgres",
    `INSERT INTO app.api_token (user_id, name, token_hash, prefix) VALUES ('${member.userId}', 'Nachtlauf', '${token.hash}', 'x')`,
  );
  const content = `${baseUrl}/api/v1/pages/${id}/content`;
  const headers = { Authorization: `Bearer ${token.token}` };
  const before = await request.get(content, { headers });
  const written = await request.put(content, {
    headers: {
      ...headers,
      "Content-Type": "text/markdown",
      "Idempotency-Key": randomUUID(),
      "If-Match": before.headers().etag!,
    },
    data: `${await before.text()}\nVom Agenten.\n`,
  });
  expect(written.status(), await written.text()).toBe(200);

  await expect(page.getByText("Agent ‚Nachtlauf‘ für Browser")).toBeVisible();
  await expect(page.locator("[data-agent-mark]")).toHaveCount(1);
  await expect(page.locator("[data-agent-mark]")).toHaveCount(0, {
    timeout: 15_000,
  });
});

test("opens a new page with the cursor in its title, which may stay empty", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(`${member.project.path}/dokumentation`);
  const add = newPageButton(page, member.project.id);
  await hydrated(add);
  await addByButton(page, () => add.dblclick(), "Sofort");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("Erster Satz");
  await expect(field(page)).toContainText("Erster Satz");

  const title = page.getByRole("heading", { level: 1 });
  await title.fill("");
  await page.keyboard.press("Enter");
  const way = page.getByRole("navigation", { name: "Pfad" });
  await expect(way).toContainText("Ohne Titel");
  await expect(
    page
      .locator("[data-single-page]")
      .getByRole("button", { name: "Aktionen für Ohne Titel" }),
  ).toBeVisible();
  await reload(page);
  await expect(title).toHaveText("");
  await expect(title).toHaveAttribute("data-ph", "Ohne Titel");
  await expect(title).not.toBeFocused();
  // One click made one page, also twice.
  await goTo(page, `${member.project.path}/dokumentation`);
  await expect(
    page.getByRole("main").getByRole("link", { name: /Ohne Titel|Sofort/ }),
  ).toHaveCount(1);
});
