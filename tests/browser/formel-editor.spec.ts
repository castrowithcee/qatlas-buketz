import { readFileSync } from "node:fs";
import path from "node:path";
import tailwind from "@tailwindcss/postcss";
import {
  expect,
  test as base,
  type Locator,
  type Page,
} from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";

// The editor for formulas on a page of its own. Needs neither the app nor an account.

const ADDRESS = "https://formel.test/";

const test = base.extend<object, { files: Map<string, [string, string]> }>({
  files: [
    async ({}, provide) => {
      const css = path.resolve("src/app/globals.css");
      const [bundle, style] = await Promise.all([
        build({
          entryPoints: ["tests/browser/formel-editor-seite.tsx"],
          bundle: true,
          format: "iife",
          jsx: "automatic",
          define: { "process.env.NODE_ENV": '"production"' },
          write: false,
        }),
        postcss([tailwind()]).process(readFileSync(css, "utf8"), { from: css }),
      ]);
      const html = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
        <title>Formel</title><link rel="stylesheet" href="/style.css"><div id="root"></div><script src="/script.js"></script></html>`;
      await provide(
        new Map([
          ["/", ["text/html", html]],
          ["/style.css", ["text/css", style.css]],
          ["/script.js", ["text/javascript", bundle.outputFiles[0]!.text]],
        ]),
      );
    },
    { scope: "worker" },
  ],
  page: async ({ page, files }, provide) => {
    await page.route(`${ADDRESS}**`, (route) => {
      const file = files.get(new URL(route.request().url()).pathname);
      return file
        ? route.fulfill({ contentType: file[0], body: file[1] })
        : route.fulfill({ status: 404 });
    });
    await page.goto(ADDRESS);
    await expect(field(page)).toBeVisible();
    await provide(page);
  },
});

const field = (page: Page) => page.getByRole("textbox", { name: "Formel" });
const chips = (page: Page) => field(page).locator(".formula-chip");
const textOf = (page: Page) => page.evaluate(() => window.page.text());
const storedOf = (page: Page) => page.evaluate(() => window.page.stored());
const shows = (page: Page, text: string) =>
  expect.poll(() => textOf(page)).toBe(text);

/** Opens a formula in which fields are written by their names in the example. */
async function open(page: Page, formula: string) {
  const stored = await page.evaluate((formula) => {
    const stored = formula.replace(/\[([^\]]+)\]/g, (_, names: string) =>
      names
        .split(".")
        .map((name) => `{#${window.page.id(name)}}`)
        .join("."),
    );
    window.page.open(stored);
    return stored;
  }, formula);
  await expect(chips(page)).toHaveCount(formula.split("[").length - 1);
  await field(page).focus();
  return stored;
}

async function press(page: Page, key: string, times = 1) {
  // ProseMirror takes back a jump to the very start for 200 ms after the focus.
  if (key === "Home") await page.waitForTimeout(250);
  for (let count = 0; count < times; count++) {
    await page.keyboard.press(key);
    // The browser tells the editor about a moved cursor a moment later.
    if (/^(Home|End|Arrow)/.test(key)) await nextFrame(page);
  }
}
const nextFrame = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        requestAnimationFrame(() => setTimeout(done));
      }),
  );

/** With an event, because not every browser lets a test use the clipboard of the system. */
const clip = (
  page: Page,
  type: "copy" | "cut" | "paste",
  text = "",
  html = "",
) =>
  field(page).evaluate(
    (element, [type, text, html]) => {
      const clipboardData = new DataTransfer();
      if (text) clipboardData.setData("text/plain", text);
      if (html) clipboardData.setData("text/html", html);
      const init = { clipboardData, bubbles: true, cancelable: true };
      element.dispatchEvent(new ClipboardEvent(type, init));
      return [...clipboardData.types].map((it) => [
        it,
        clipboardData.getData(it),
      ]);
    },
    [type, text, html] as const,
  );

test("writes a formula and turns its fields into chips", async ({ page }) => {
  await field(page).click();
  await page.keyboard.type(
    'LET(ort, {Lieferant.Region}, UPPER({Name}) & "{Preis}" & ort',
  );
  await expect(chips(page)).toHaveText(["Lieferant.Region", "Name"]);
  await expect(field(page)).toHaveAccessibleDescription(
    "Klammer fehlt: Diese hier wird nicht geschlossen",
  );
  await expect(field(page)).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.type(")");
  await expect(field(page)).toHaveAccessibleDescription("");
  await expect(field(page)).toHaveAttribute("aria-invalid", "false");
  await expect(field(page)).toHaveAttribute("aria-multiline", "true");
  await expect(page.locator(".formula-match")).toHaveText(["(", ")"]);
  // Read as names, without any braces.
  await expect(field(page)).toMatchAriaSnapshot(`
    - textbox "Formel":
      - paragraph: /^LET.*ort, ?Lieferant.Region ?, ?UPPER.* ?Name ?/
  `);

  await press(page, "Home");
  await press(page, "Shift+Enter");
  await page.keyboard.type("  ");
  await press(page, "Enter");
  await shows(
    page,
    '\n  \nLET(ort, {Lieferant.Region}, UPPER({Name}) & "{Preis}" & ort)',
  );
  await press(page, "Backspace", 4);
  expect(await textOf(page)).toMatch(/^LET/);
});

test("moves the cursor around chips and deletes them as a whole", async ({
  page,
}) => {
  await open(page, "[Preis][Bestand][Rabatt]");
  // Behind, between and in front of them.
  for (const [moves, text] of [
    [0, "{Preis}{Bestand}{Rabatt}x"],
    [1, "{Preis}{Bestand}x{Rabatt}"],
    [2, "{Preis}x{Bestand}{Rabatt}"],
    [3, "x{Preis}{Bestand}{Rabatt}"],
  ] as const) {
    await press(page, "End");
    await press(page, "ArrowLeft", moves);
    await page.keyboard.type("x");
    await shows(page, text);
    await press(page, "Backspace");
    await shows(page, "{Preis}{Bestand}{Rabatt}");
  }
  await press(page, "Home");
  await press(page, "ArrowRight", 2);
  await expect(page.locator("[class*=formula-cursor-be]")).toBeVisible();
  await page.keyboard.type("+");
  await shows(page, "{Preis}{Bestand}+{Rabatt}");
  await expect(page.locator("[class*=formula-cursor-be]")).toHaveCount(0);
  await press(page, "ArrowLeft");
  await press(page, "Backspace");
  await shows(page, "{Preis}+{Rabatt}");
  await press(page, "ArrowRight");
  await press(page, "Delete");
  await shows(page, "{Preis}+");
  await press(page, "Backspace", 2);
  await shows(page, "");
  await expect(field(page).locator("[data-placeholder]")).toBeVisible();
});

test("puts the cursor in front of a chip and behind it with a click", async ({
  page,
}) => {
  await open(page, "[Preis][Bestand]");
  const box = (await chips(page).nth(1).boundingBox())!;
  await page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
  await page.keyboard.type("x");
  await shows(page, "{Preis}{Bestand}x");
  await press(page, "Backspace");
  await page.mouse.click(box.x + 3, box.y + box.height / 2);
  await page.keyboard.type("x");
  await shows(page, "{Preis}x{Bestand}");
});

test("copies and pastes plain text across chips", async ({ page }) => {
  const stored = await open(page, "ROUND([Preis] * [Bestand],\n  2)");
  await press(page, "ArrowUp");
  await press(page, "Home");
  await press(page, "ArrowRight", 6);
  // Over a chip, a sign and one more chip.
  await press(page, "Shift+ArrowRight", 5);
  const text = "{Preis} * {Bestand}";
  expect(await clip(page, "copy")).toEqual([["text/plain", text]]);
  expect(await clip(page, "cut")).toEqual([["text/plain", text]]);
  await shows(page, "ROUND(,\n  2)");
  await clip(page, "paste", text, "<h1>{Preis}</h1><b>fremd</b>");
  await expect(chips(page)).toHaveText(["Preis", "Bestand"]);
  expect(await storedOf(page)).toBe(stored);
  // The field has no other look than its own.
  await expect(field(page).locator("h1, b")).toHaveCount(0);

  await press(page, "ControlOrMeta+a");
  await clip(page, "paste", 'IF({Aktiv},\r\n"{Name}", {Name})');
  await shows(page, 'IF({Aktiv},\n"{Name}", {Name})');
  await expect(chips(page)).toHaveText(["Aktiv", "Name"]);
});

test("takes back every insertion on its own", async ({ page }) => {
  await field(page).click();
  await page.keyboard.type("1 + ");
  await page.evaluate(() => window.page.field("Preis"));
  await page.keyboard.type(" * ");
  await page.evaluate(() => window.page.call("ROUND"));
  await page.keyboard.type("{Bestand}");
  await shows(page, "1 + {Preis} * ROUND({Bestand})");
  const undo = () => press(page, "ControlOrMeta+z");
  const steps = ["1 + {Preis} * ROUND({Bestand})"];
  while (steps.at(-1) !== "" && steps.length < 20) {
    await undo();
    steps.push(await textOf(page));
  }
  for (const step of [
    "1 + {Preis} * ROUND()",
    "1 + {Preis} * ",
    "1 + {Preis}",
    "1 + ",
  ]) {
    expect(steps).toContain(step);
  }
  await press(page, "ControlOrMeta+Shift+z", steps.length - 1);
  await shows(page, "1 + {Preis} * ROUND({Bestand})");
  await expect(chips(page)).toHaveText(["Preis", "Bestand"]);
});

test("shows renamed, deleted and hidden fields at once", async ({ page }) => {
  const stored = await open(page, "[Preis] * [Bestand] + [Rabatt]");
  // The old name belongs to another field now.
  await page.evaluate(() =>
    window.page.change({
      Preis: { name: "Kosten" },
      Notiz: { name: "Preis" },
      Rabatt: { state: "hidden" },
    }),
  );
  await expect(chips(page)).toHaveText([
    "Kosten",
    "Bestand",
    "Keine Berechtigung",
  ]);
  expect(await storedOf(page)).toBe(stored);
  await page.evaluate(() =>
    window.page.change({ Bestand: { state: "deleted" } }),
  );
  await expect(chips(page)).toHaveText([
    "Preis",
    "Bestand (gelöscht)",
    "Rabatt",
  ]);
  await expect(chips(page).nth(1)).toHaveAttribute("data-state", "deleted");
  await expect(field(page)).toHaveAccessibleDescription(
    "Das Feld „Bestand“ wurde gelöscht",
  );
  // Goes on where it was.
  await page.keyboard.type(" + 1");
  await shows(
    page,
    "{Preis} * {#" +
      (await page.evaluate(() => window.page.id("Bestand"))) +
      "} + {Rabatt} + 1",
  );
});

test("writes accents and long formulas without delay", async ({ page }) => {
  await field(page).click();
  await page.keyboard.insertText('"é ü ñ" & ');
  await page.keyboard.insertText("{Preis}");
  await expect(chips(page)).toHaveText(["Preis"]);

  const part = "ROUND([Preis] * [Bestand], 2) + ";
  await open(page, `${part.repeat(70)}1`);
  expect((await textOf(page)).length).toBeGreaterThan(2_000);
  await expect(chips(page)).toHaveCount(140);
  await press(page, "ArrowLeft", 20);
  const times = await field(page).evaluate(async (element) => {
    const times: number[] = [];
    for (const sign of "1234567890") {
      const start = performance.now();
      document.execCommand("insertText", false, sign);
      // The changes of the document are read in a task of their own.
      await new Promise((resolve) => setTimeout(resolve));
      element.getBoundingClientRect();
      times.push(performance.now() - start);
    }
    return times.sort((a, b) => a - b);
  });
  test.info().annotations.push({ type: "ms", description: times.join() });
  expect(times[5]).toBeLessThan(200);
  expect(await textOf(page)).toContain("1234567890");
});

test("waits with chips until a composition is over", async ({ page }) => {
  await field(page).click();
  await page.keyboard.type("1 + ");
  // Like an on-screen keyboard, which changes the text by itself.
  const compose = (event: string, text?: string) =>
    field(page).evaluate(
      (element, [event, text]) => {
        if (text !== undefined) {
          const line = element.querySelector("p")!;
          const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
          let last = walker.nextNode() as Text;
          while (walker.nextNode()) last = walker.currentNode as Text;
          last.appendData(text);
          getSelection()!.collapse(last, last.length);
        }
        element.dispatchEvent(new CompositionEvent(event, { bubbles: true }));
      },
      [event, text] as const,
    );
  await compose("compositionstart");
  await compose("compositionupdate", "{Pre");
  await shows(page, "1 + {Pre");
  await compose("compositionupdate", "is}");
  await shows(page, "1 + {Preis}");
  await expect(chips(page)).toHaveCount(0);
  await compose("compositionend");
  await expect(chips(page)).toHaveText(["Preis"]);
  await page.keyboard.type(" * 2");
  await shows(page, "1 + {Preis} * 2");
});

const dialog = (page: Page) =>
  page.getByRole("dialog", { name: "Formel bearbeiten" });
const button = (page: Page, name: string) => page.getByRole("button", { name });
const suggestions = (page: Page) =>
  page.getByRole("listbox", { name: "Vorschläge" });
const everything = (page: Page) =>
  page.getByRole("listbox", { name: "Felder und Funktionen" });

/** Opens a formula with its fields by their names in the whole editor. */
async function edit(page: Page, formula = "") {
  await page.evaluate((formula) => {
    window.page.edit(
      formula.replace(
        /\[([^\]]+)\]/g,
        (_, name: string) => `{#${window.page.id(name)}}`,
      ),
    );
  }, formula);
  await expect(dialog(page)).toBeVisible();
  await expect(chips(page)).toHaveCount(formula.split("[").length - 1);
}
const applied = (page: Page) => page.evaluate(() => window.page.applied);
const labelText = (page: Page) =>
  page.evaluate(() => {
    const id = (name: string) => `{#${window.page.id(name)}}`;
    return `LET(herkunft, ${id("Lieferant")}.${id("Region")}, UPPER(${id("Name")}) & " aus " & herkunft & ", " & ${id("Preis")})`;
  });
const LABEL = "SCHRAUBE M8 aus Nord, 12,50\u00a0€";

test("writes a whole formula by keyboard alone", async ({ page }) => {
  await edit(page);
  await page.getByRole("textbox", { name: "Name" }).focus();
  await press(page, "Tab");
  await expect(field(page)).toBeFocused();
  const type = (text: string) => page.keyboard.type(text);
  const take = async (name: string, key = "Enter") => {
    const option = suggestions(page).getByRole("option", {
      name,
      selected: true,
    });
    await expect(option).toBeInViewport();
    await press(page, key);
    await expect(suggestions(page)).toHaveCount(0);
  };
  await type("zwischenerg");
  await take("LET");
  // The name of a variable is a new one.
  await type("herkunft");
  await expect(suggestions(page)).toHaveCount(0);
  await type(", Lieferant.");
  await expect(suggestions(page).getByRole("option")).toHaveText([
    /^Lieferant\.Name/,
    /^Lieferant\.Region/,
    /^Lieferant\.E-Mail/,
  ]);
  await press(page, "ArrowDown");
  const active = await field(page).getAttribute("aria-activedescendant");
  await expect(page.locator(`[id="${active}"]`)).toHaveText(/Region/);
  await take("Lieferant.Region", "Tab");
  await type(", groß");
  await take("UPPER");
  await type("{Na");
  await take("Name");
  await press(page, "ArrowRight");
  await type(' & " aus ');
  await expect(suggestions(page)).toHaveCount(0);
  await type('" & her');
  await take("herkunft");
  await type(' & ", " & Pr');
  await press(page, "Escape");
  await expect(suggestions(page)).toHaveCount(0);
  await expect(dialog(page)).toBeVisible();
  await type("e");
  await take("Preis", "Tab");
  await expect(dialog(page).locator("output")).toHaveText(LABEL);
  await expect(dialog(page).getByText("Text", { exact: true })).not.toHaveCount(
    0,
  );

  // Without a list, Tab goes on as everywhere.
  await press(page, "Tab");
  await expect(field(page)).not.toBeFocused();
  await button(page, "Übernehmen").focus();
  await press(page, "Enter");
  await expect(dialog(page)).toHaveCount(0);
  expect(await applied(page)).toEqual({
    stored: await labelText(page),
    format: null,
  });
});

test.describe("by touch", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });

  test("puts a whole formula together", async ({ page }) => {
    await edit(page);
    const type = (text: string) => page.keyboard.type(text);
    const tap = async (list: Locator, name: string | RegExp) => {
      const option = list.getByRole("option", { name }).first();
      await option.tap();
      // The keyboard of the phone stays, or comes back.
      await expect(field(page)).toBeFocused();
    };
    const tab = (name: string) => page.getByRole("tab", { name }).tap();
    await field(page).tap();
    await type("let");
    const row = suggestions(page).getByRole("option").first();
    expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await tap(suggestions(page), /^LET/);
    await type("herkunft, ");
    await expect(everything(page)).toBeHidden();
    await tab("Felder");
    await tap(everything(page), /^Region/);
    await expect(chips(page)).toHaveText(["Lieferant.Region"]);
    await type(", ");
    await tab("Funktionen");
    await tap(everything(page), /^UPPER/);
    await type("na");
    await tap(suggestions(page), /^Name/);
    // Steps over the bracket, because there are no arrow keys.
    await type(') & " aus " & her');
    await tap(suggestions(page), /^herkunft/);
    await type(' & ", " & pre');
    await tap(suggestions(page), /^Preis/);
    await type(")");
    await tab("Ergebnis");
    await expect(page.locator("output")).toHaveText(LABEL);
    await button(page, "Übernehmen").tap();
    await expect(dialog(page)).toHaveCount(0);
    expect((await applied(page))!.stored).toBe(await labelText(page));
  });

  test("changes the tabs with the arrow keys", async ({ page }) => {
    await edit(page);
    await page.getByRole("tab", { name: "Ergebnis" }).focus();
    await press(page, "ArrowLeft");
    const tab = page.getByRole("tab", { name: "Funktionen" });
    await expect(tab).toBeFocused();
    await expect(tab).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("tabpanel", { name: "Funktionen" }),
    ).toBeVisible();
    await expect(everything(page).getByRole("group").first()).toHaveAttribute(
      "aria-label",
      "Logik",
    );
  });
});

test("applies neither a wrong formula nor a refused one", async ({ page }) => {
  await edit(page);
  await field(page).click();
  await page.keyboard.type("“Wein” ");
  const apply = button(page, "Übernehmen");
  // It says why it does nothing.
  await apply.click({ force: true });
  await expect(
    page.getByText("Behebe zuerst den Fehler in der Formel."),
  ).toBeVisible();
  await expect(apply).toBeFocused();
  await expect(dialog(page)).toBeVisible();
  await button(page, "Nimm gerade Anführungszeichen").click();
  await expect(field(page)).toBeFocused();
  await expect(page.locator("output")).toHaveText("Wein");

  await page.evaluate(
    () => (window.page.refusal = { message: "Die Verbindung fehlt." }),
  );
  await apply.click();
  await expect(page.getByText("Die Verbindung fehlt.")).toBeVisible();
  expect(await applied(page)).toBeNull();
  await apply.click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await applied(page))!.stored).toBe('"Wein" ');
});

test("loses nothing through a click beside it or Escape", async ({ page }) => {
  const beside = () => page.mouse.click(5, 5);
  const question = page.getByRole("dialog", { name: "Änderungen verwerfen?" });
  await edit(page, "[Preis] * 2");
  await beside();
  await expect(dialog(page)).toHaveCount(0);

  await edit(page, "[Preis] * 2");
  await field(page).focus();
  await press(page, "End");
  await page.keyboard.type("5");
  for (const close of [beside, () => press(page, "Escape")]) {
    await close();
    await expect(question).toBeVisible();
    await question.getByRole("button", { name: "Abbrechen" }).click();
    await expect(question).toHaveCount(0);
    await expect(field(page)).toContainText("* 25");
  }
  await beside();
  await question.getByRole("button", { name: "Verwerfen" }).click();
  await expect(dialog(page)).toHaveCount(0);
});

test("shows that a field of the open formula was deleted", async ({ page }) => {
  await edit(page, "[Preis] * 2");
  await expect(page.locator("output")).toHaveText("25,00\u00a0€");
  const option = everything(page).getByRole("option", { name: /^Preis/ });
  await expect(option).toHaveCount(1);
  await page.evaluate(() =>
    window.page.change({ Preis: { state: "deleted" } }),
  );
  await expect(chips(page)).toHaveText(["Preis (gelöscht)"]);
  await expect(field(page)).toHaveAccessibleDescription(
    "Das Feld „Preis“ wurde gelöscht",
  );
  await expect(option).toHaveCount(0);
  await expect(page.locator("output")).toHaveCount(0);
  await button(page, "Übernehmen").click({ force: true });
  await expect(dialog(page)).toBeVisible();

  await field(page).focus();
  await press(page, "Home");
  await press(page, "Delete");
  await page.keyboard.type("Best");
  await press(page, "Enter");
  await expect(page.locator("output")).toHaveText("16");
  await page.locator("label", { hasText: "Prozent" }).click();
  await expect(page.locator("output")).toHaveText("1600\u00a0%");
  await button(page, "Übernehmen").click();
  await expect(dialog(page)).toHaveCount(0);
  expect((await applied(page))!.format).toEqual({ kind: "percent" });
});
