import { createHash } from "node:crypto";
import type { Locator, Page } from "@playwright/test";
import { zip } from "../../src/reader/test-files";
import { expect, goTo, hydrated, openBeside, test } from "./fixtures";

const PHONE = { width: 375, height: 760 };
const button = (scope: Page | Locator, name: string | RegExp) =>
  scope.getByRole("button", { name, exact: true });

async function press(page: Page, name: string) {
  const found = button(page, name).first();
  await hydrated(found);
  await found.click();
}

async function upload(
  page: Page,
  name: string,
  content: string,
  label: RegExp = /CSV-Datei/,
) {
  const input = page.getByLabel(label);
  await hydrated(input);
  await input.setInputFiles({
    name,
    mimeType: "text/plain",
    buffer: Buffer.from(content),
  });
  await press(page, "Hochladen und prüfen");
  await expect(page).toHaveURL(/\/einstellungen\/import\/[0-9a-f-]+/);
}

/** From the mapping to the result. */
async function finish(page: Page) {
  await press(page, "Vorschau anfordern");
  await press(page, "Import starten");
  await expect(page.getByRole("heading", { name: "Abgleich" })).toBeVisible({
    timeout: 60_000,
  });
}

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

const linked = JSON.stringify({
  format: "qatlas-one-base",
  formatVersion: 1,
  source: "test:werkstatt",
  base: { name: "Werkstatt" },
  tables: [
    {
      id: "a",
      name: "Geräte",
      fields: [
        { id: "n", name: "Name", type: "text" },
        {
          id: "k",
          name: "Kunde",
          type: "link",
          link: { kind: "entry", multiple: false, table: "b" },
        },
      ],
      entries: [{ id: "1", values: { n: "Bohrer", k: ["2"] } }],
    },
    {
      id: "b",
      name: "Kunden",
      fields: [{ id: "n", name: "Name", type: "text" }],
      entries: [{ id: "2", values: { n: "Anna Beispiel" } }],
    },
  ],
});

const csv =
  "ID;Name;Preis;Gekauft\n1;Säge;12,50;01.02.2025\n2;Feile;3,00;24.12.2024\n";

test("imports a base with two linked tables as a new base", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/bases`);
  await page.getByRole("link", { name: "Base importieren" }).click();
  await upload(page, "werkstatt.json", linked, /Base im Format/);
  await finish(page);
  await expect(page.getByText("Fehlt: 0.")).toHaveCount(2);

  const base = page.url().split("/einstellungen")[0]!;
  const beside = await openBeside(page, new URL(base).pathname);
  await expect(beside.getByRole("table")).toContainText("Bohrer");
  await expect(beside.getByRole("table")).toContainText("Anna Beispiel");
});

test("imports a CSV file into a new table, and again without a change", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/bases`);
  await page.getByRole("link", { name: "Base importieren" }).click();
  await upload(page, "inventar.csv", csv);
  await press(page, "Spalten übernehmen");
  await finish(page);
  const job = new URL(page.url()).pathname;
  const imports = job.slice(0, job.lastIndexOf("/"));

  const again = await openBeside(page, imports);
  await upload(again, "inventar.csv", csv);
  await press(again, "Spalten übernehmen");
  await press(again, "Vorschau anfordern");
  await expect(again.getByText("Neu angelegt werden 0 Einträge")).toBeVisible({
    timeout: 60_000,
  });
  await expect(again.getByText("inventar, Unverändert")).toHaveCount(2);
});

test("fits on a phone", async ({ page, member }) => {
  await page.setViewportSize(PHONE);
  await member.signIn();
  await page.goto(`/workspaces/${member.workspace.id}/bases/importieren`);
  await upload(page, "werkstatt.json", linked, /Base im Format/);
  await expect(button(page, "Vorschau anfordern").first()).toBeVisible({
    timeout: 60_000,
  });
  await expectNoOverflow(page);
  await press(page, "Vorschau anfordern");
  await expect(button(page, "Import starten")).toBeVisible({ timeout: 60_000 });
  await expectNoOverflow(page);
});

const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CONTENT = "Messprotokoll";
const ARCHIVE = zip({
  "base.json": JSON.stringify({
    format: "qatlas-one-base",
    formatVersion: 1,
    source: `qatlas-one:${uuid(1)}`,
    base: { name: "Archiv", timeZone: "Europe/Berlin" },
    persons: [],
    folders: [],
    files: [
      {
        id: uuid(2),
        name: "protokoll.txt",
        folderId: null,
        path: "files/1/protokoll.txt",
        size: Buffer.byteLength(CONTENT),
        sha256: createHash("sha256").update(CONTENT).digest("hex"),
      },
    ],
    tables: [
      {
        id: uuid(3),
        name: "Geräte",
        fields: [
          { id: uuid(4), name: "Name", type: "text" },
          { id: uuid(5), name: "Preis", type: "number" },
          {
            id: uuid(6),
            name: "Doppelt",
            type: "number",
            sourceType: "formula",
            formula: `{#${uuid(5)}} * 2`,
          },
          { id: uuid(7), name: "Unterlagen", type: "file" },
        ],
        entries: [
          {
            id: uuid(8),
            values: {
              [uuid(4)]: "Bohrer",
              [uuid(5)]: 111,
              [uuid(6)]: 222,
              [uuid(7)]: [uuid(2)],
            },
          },
        ],
      },
    ],
  }),
  "files/1/protokoll.txt": CONTENT,
});

async function pressByKeyboard(page: Page, found: Locator) {
  await hydrated(found);
  await found.focus();
  await page.keyboard.press("Enter");
}

for (const width of [375, 1280]) {
  test(`imports an archive with a file and a formula at ${width} pixels`, async ({
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    await page.goto(`/workspaces/${member.workspace.id}/bases/importieren`);
    const input = page.getByLabel(/Archiv einer Base/);
    await hydrated(input);
    await input.setInputFiles({
      name: "archiv.zip",
      mimeType: "application/zip",
      buffer: ARCHIVE,
    });
    await expect(
      page.getByText("Archiv einer Base aus Qatlas One"),
    ).toBeVisible();
    await pressByKeyboard(page, button(page, "Hochladen und prüfen"));
    await expect(page).toHaveURL(/\/einstellungen\/import\/[0-9a-f-]+/);

    const preview = button(page, "Vorschau anfordern").first();
    await expect(preview).toBeVisible({ timeout: 60_000 });
    await pressByKeyboard(page, preview);
    const start = button(page, "Import starten");
    await expect(start).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { name: "Dateien" })).toBeVisible();
    await expectNoOverflow(page);
    await pressByKeyboard(page, start);
    await expect(page.getByRole("heading", { name: "Abgleich" })).toBeVisible({
      timeout: 60_000,
    });
    await expect(
      page.getByText("Formelergebnisse verglichen: 1, davon abweichend: 0."),
    ).toBeVisible();
    await expectNoOverflow(page);

    const base = new URL(page.url()).pathname.split("/einstellungen")[0]!;
    await goTo(page, base);
    await pressByKeyboard(
      page,
      // A phone shows a card instead of a row.
      width < 768
        ? button(page.getByRole("main"), /^Bohrer/)
        : button(page.getByRole("rowheader"), "Bohrer").first(),
    );
    const entry = page.getByRole("dialog", { name: "Bohrer", exact: true });
    await expect(entry.getByText("protokoll.txt").first()).toBeVisible();
    await expect(entry.getByText("222", { exact: true }).first()).toBeVisible();
  });
}
