import { readFileSync } from "node:fs";
import path from "node:path";
import tailwind from "@tailwindcss/postcss";
import { expect, test as base, type Page } from "@playwright/test";
import { build } from "esbuild";
import postcss from "postcss";

// The field for formulas on a page of its own. Needs neither the app nor an account.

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
  for (let count = 0; count < times; count++) await page.keyboard.press(key);
}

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

test("schreibt eine Formel und macht aus Feldern Chips", async ({ page }) => {
  await field(page).click();
  await page.keyboard.type(
    'LET(ort, {Lieferant.Region}, UPPER({Name}) & "{Preis}" & ort',
  );
  await expect(chips(page)).toHaveText(["Lieferant.Region", "Name"]);
  const status = page.getByRole("status");
  await expect(status).toHaveText(
    "Klammer fehlt: Diese hier wird nicht geschlossen",
  );
  await expect(field(page)).toHaveAccessibleDescription(/Klammer fehlt/);
  await expect(field(page)).toHaveAttribute("aria-invalid", "true");
  await page.keyboard.type(")");
  await expect(status).toBeEmpty();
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

test("bewegt den Cursor um Chips herum und löscht sie ganz", async ({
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
  await expect(page.locator(".formula-cursor")).toBeVisible();
  await page.keyboard.type("+");
  await shows(page, "{Preis}{Bestand}+{Rabatt}");
  await expect(page.locator(".formula-cursor")).toHaveCount(0);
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

test("setzt den Cursor per Klick vor und hinter einen Chip", async ({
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

test("kopiert und fügt über Chips hinweg reinen Text ein", async ({ page }) => {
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

test("nimmt jedes Einfügen einzeln zurück", async ({ page }) => {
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

test("zeigt umbenannte, gelöschte und verborgene Felder sofort", async ({
  page,
}) => {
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
  await expect(page.getByRole("status")).toHaveText(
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

test("schreibt Akzente und lange Formeln ohne Verzögerung", async ({
  page,
}) => {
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

test("wartet mit Chips, bis eine Eingabe mit Vorschlägen fertig ist", async ({
  page,
}) => {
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
