import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { expect, test } from "./fixtures";

type Member = {
  project: { id: string; path: string };
  workspace: { id: string };
};

const field = (page: Page) =>
  page.getByRole("textbox", { name: "Inhalt der Seite" });
const saved = (page: Page) =>
  expect(page.getByText("Vom Server bestätigt")).toBeVisible();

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
    path: `${project.path}/dokumentation/${id}`,
    markdown: async () =>
      (await page.request.get(`/api/v1/pages/${id}/content`)).text(),
  };
}

/** Lets the test take the service `collab` away and give it back, with everything else still there. */
async function controlService(context: BrowserContext) {
  const cuts = new Set<() => Promise<unknown>>();
  let isGone = false;
  await context.routeWebSocket(/\/collab\//, (socket) => {
    if (isGone) return socket.close({ code: 1013, reason: "later" });
    const service = socket.connectToServer();
    cuts.add(() =>
      Promise.all([
        socket.close({ code: 1012, reason: "restart" }),
        service.close(),
      ]),
    );
  });
  return {
    async take() {
      isGone = true;
      for (const cut of cuts) await cut();
      cuts.clear();
    },
    giveBack: () => void (isGone = false),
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

test("loses nothing without a connection, not even with a reload", async ({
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
  await writeAfter(page, "Anfang.", " Ohne Verbindung geschrieben.");
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await expect(page.getByText(/Du kannst weiterschreiben/)).toBeVisible();
  expect(await markdown()).toBe("Anfang.\n");

  await page.reload();
  await expect(page.getByText(/gerade nicht schreiben/)).toBeVisible();
  await expect(page.getByText("Lokal gespeichert")).toBeVisible();
  await expect(page.getByText("Anfang.", { exact: true })).toBeVisible();

  service.giveBack();
  // The next try may be half a minute away.
  await expect(field(page)).toContainText(
    "Anfang. Ohne Verbindung geschrieben.",
    { timeout: 45_000 },
  );
  await saved(page);
  expect(await markdown()).toBe("Anfang. Ohne Verbindung geschrieben.\n");
});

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
  await expect(page.getByText(/Bilder lassen sich noch nicht/)).toBeVisible();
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
