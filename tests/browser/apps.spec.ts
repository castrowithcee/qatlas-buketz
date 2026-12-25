import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import {
  addLager,
  addStore,
  card,
  frame,
  free,
  heading,
  pages,
  partId,
  region,
  SECRET,
  send,
} from "./apps";
import { expect, goTo, hydrated, reload, sql, test } from "./fixtures";

/** Nothing reaches beyond the window, and no block has a bar of its own to scroll. */
async function expectNoScrolling(page: Page) {
  await expect(page.locator("[data-block] [aria-busy=true]")).toHaveCount(0);
  expect(
    await page.evaluate(() => {
      const root = document.documentElement;
      const scrolls = (element: Element) => {
        // Such as the values of a chart, folded until somebody wants them.
        if (!element.checkVisibility()) return false;
        const { overflowX, overflowY } = getComputedStyle(element);
        const may = (overflow: string) => /auto|scroll/.test(overflow);
        return (
          (may(overflowX) && element.scrollWidth > element.clientWidth) ||
          (may(overflowY) && element.scrollHeight > element.clientHeight)
        );
      };
      return {
        beyond: Math.max(0, root.scrollWidth - root.clientWidth),
        blocks: [...document.querySelectorAll("[data-block] *")]
          .filter(scrolls)
          .map((element) => element.outerHTML.slice(0, 200)),
      };
    }),
  ).toEqual({ beyond: 0, blocks: [] });
}

test("shows a store with its numbers, charts, cards and columns", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await member.signIn();
  const store = await addStore(page, member);
  // A real image, which comes through the app alone.
  const image = await (await page.request.get("/icon/192")).body();
  const file = await send(
    page,
    "POST",
    `${store.at}/files?name=etikett.png`,
    image,
  );
  await filesScanned(member.workspace.id);
  const entries = `${store.at}/tables/${store.table.wines}/entries`;
  const { data } = await send<{
    data: { id: string; name: string; version: number }[];
  }>(page, "GET", entries);
  const [riesling] = data;
  await send(page, "PATCH", `${entries}/${riesling!.id}`, {
    version: riesling!.version,
    values: { [store.field.label]: [file.id] },
  });
  const app = await addLager(page, store);

  await page.goto(app.path);
  await expect(page).toHaveTitle("Heute – Lager");
  await expect(heading(page, "Heute")).toBeVisible();
  // Nothing of Buketz stands around it.
  await expect(
    page.getByRole("navigation", { name: "Hauptnavigation" }),
  ).toHaveCount(0);
  await expect(region(page, "Knappe Weine")).toContainText("2");
  await expect(region(page, "Wert im Lager")).toContainText(
    /6\.620,00\s€.*Lagerwert aus 5 Einträgen/,
  );
  const chart = region(page, "Bestand nach Rebsorte");
  await expect(chart).toContainText("Riesling");
  await expect(chart).toContainText("176");
  await expect(chart).toContainText("Ohne Angabe");
  // The form has a place and no word yet, in the page as in what the server sends.
  await expect(page.getByText("Bestellung erfassen")).toHaveCount(0);
  const boxes = await page.locator("[data-block]:visible").evaluateAll((all) =>
    all.map((one) => {
      const { left, top, width } = one.getBoundingClientRect();
      return [left, top, width].map(Math.round);
    }),
  );
  // Two numbers beside each other, and the chart below them as wide as seven of twelve columns.
  expect(boxes[0]![1]).toBe(boxes[1]![1]);
  expect(boxes[2]![0]).toBe(boxes[0]![0]);
  expect(boxes[2]![1]).toBeGreaterThan(boxes[0]![1]!);
  expect(boxes[2]![2]! / boxes[0]![2]!).toBeCloseTo(7 / 4, 1);

  const links = pages(page).getByRole("link");
  await expect(links).toHaveText([
    "Heute",
    "Weine",
    "Sortiment",
    "Bestellungen",
  ]);
  await expect(links.first()).toHaveAttribute("aria-current", "page");
  await hydrated(links.nth(2));
  await links.nth(2).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page, "Sortiment")).toBeVisible();
  await expect(page).toHaveURL(`${app.path}/${app.pages[2]!.id}`);
  await expect(links.nth(2)).toHaveAttribute("aria-current", "page");
  await expect(card(page, "Riesling vom Kalkstein")).toContainText(
    "Weingut Sander",
  );
  const picture = card(page, "Riesling vom Kalkstein").locator("img");
  await expect(picture).toHaveAttribute("src", /^\/api\/v1\/apps\//);
  await expect
    .poll(() =>
      picture.evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);
  const rows = page.getByRole("table", { name: "Bestandsliste" });
  await expect(rows.getByRole("rowheader")).toHaveText([
    /Riesling Spätlese/,
    /Riesling vom Kalkstein/,
    /Pinot Gris/,
    /Nebbiolo/,
    /Barbera/,
  ]);
  await expect(region(page, "Bestandsliste")).toContainText(
    "Bestand: Summe 231",
  );
  await rows.getByRole("button", { name: /Riesling Spätlese/ }).click();
  const values = page.getByRole("dialog", { name: "Riesling Spätlese" });
  await expect(values).toContainText(/Lagerwert\s*4\.000,00\s€/);
  await page.keyboard.press("Escape");
  await expect(values).toHaveCount(0);

  await links.nth(3).click();
  await expect(region(page, /^Bezahlt\s*2$/).getByRole("listitem")).toHaveText([
    "B-1039",
    "B-1040",
  ]);
  await expect(
    region(page, /^Versendet\s*1$/).getByRole("listitem"),
  ).toHaveText(["B-1045"]);
  await expect(region(page, /^Ohne Status\s*1$/)).toContainText("B-1048");

  await links.nth(1).click();
  await expect(heading(page, "Weine")).toBeVisible();
  await expect(page.getByRole("definition").first()).toHaveText(
    "Riesling vom Kalkstein",
  );
  await expect(
    page.getByRole("img", { name: "Etikett: etikett.png" }),
  ).toBeVisible();

  // Whoever sees the base goes back to its apps.
  await page.getByRole("link", { name: "App verlassen" }).click();
  await expect(page).toHaveURL(new RegExp(`/bases/${store.base}/apps$`));
});

test("is of use on a phone, where nothing but the page scrolls", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await member.signIn();
  const app = await addLager(page, await addStore(page, member));
  for (const { id, name } of app.pages) {
    await goTo(page, `${app.path}/${id}`);
    await expect(heading(page, name)).toBeVisible();
    // What lies further down is loaded once it comes near.
    await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
    await expectNoScrolling(page);
  }
  await goTo(page, app.path);
  await expect(region(page, "Wert im Lager")).toContainText("6.620,00");
  const lefts = await page
    .locator("[data-block]:visible")
    .evaluateAll((all) =>
      all.map((one) => Math.round(one.getBoundingClientRect().left)),
    );
  expect(new Set(lefts).size).toBe(1);
  await page.addStyleTag({ content: "html { font-size: 200% }" });
  await page.evaluate(() => scrollTo(0, document.body.scrollHeight));
  await expectNoScrolling(page);
});

test("loads 30 blocks as they come near, three at once, and has no navigation for a single page", async ({
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await member.signIn();
  const store = await addStore(page, member);
  const list = await store.addView("wines", "Liste", "list", {
    fields: [store.field.maker],
  });
  const app = await store.addApp("Übersicht", [
    free(
      "Alles",
      "wine",
      Array.from({ length: 30 }, (_, n) => ({
        ...frame((n % 2) * 6, Math.floor(n / 2) * 6, 6, 6),
        type: "view",
        viewId: list,
      })),
    ),
  ]);
  let running = 0;
  let most = 0;
  let count = 0;
  await page.route(/\/api\/v1\/apps\/.*\/entries/, async (route) => {
    count += 1;
    running += 1;
    most = Math.max(most, running);
    const response = await route.fetch();
    // Before the page has the answer and can ask for the next one.
    running -= 1;
    await route.fulfill({ response });
  });
  await page.goto(app.path);
  await expect(pages(page)).toHaveCount(0);
  const blocks = region(page, "Liste");
  await expect(blocks).toHaveCount(30);
  await expect(blocks.first()).toContainText("Barbera d’Asti");
  await expect(blocks.last()).toHaveAttribute("aria-busy", "true");
  expect(count).toBeLessThan(30);
  await blocks.last().scrollIntoViewIfNeeded();
  await expect(blocks.last()).toContainText("Barbera d’Asti");
  for (const block of await blocks.all()) {
    await block.scrollIntoViewIfNeeded();
    await expect(block).toContainText("Barbera d’Asti");
  }
  expect(count).toBe(30);
  expect(most).toBeLessThanOrEqual(3);

  // The connection breaks and comes back.
  await page.unroute(/\/api\/v1\/apps\/.*\/entries/);
  await page.route(/\/api\/v1\/apps\/.*\/entries/, (route) => route.abort());
  await reload(page);
  const first = blocks.first();
  // The browser comes back to where the page was scrolled to.
  await first.scrollIntoViewIfNeeded();
  await expect(first.getByRole("alert")).toContainText(
    "Prüfe deine Verbindung",
  );
  await page.unroute(/\/api\/v1\/apps\/.*\/entries/);
  await first.getByRole("button", { name: "Erneut versuchen" }).click();
  await expect(first).toContainText("Barbera d’Asti");
  await expect(first.getByRole("alert")).toHaveCount(0);
});

test("tells what is missing to whoever manages the base, and nobody else that it is", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  await send(page, "POST", `${store.at}/apps/${app.id}/access`, {
    accountId: colleague.userId,
    level: "view",
  });
  const worth = `${store.at}/tables/${store.table.wines}/fields/${store.field.worth}`;
  const { version } = await send(page, "GET", worth);
  await send(page, "DELETE", worth, undefined, version);

  await page.goto(app.path);
  const note = page.getByText("fehlt etwas");
  await hydrated(pages(page).getByRole("link").first());
  await note.click();
  await expect(
    page.getByText(
      "Seite „Heute“, Baustein 2, Ansicht „Wert im Lager“: Ein Feld gibt es nicht mehr.",
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Seite „Weine“, Baustein 4, Feld", { exact: false }),
  ).toBeVisible();
  await expect(region(page, "Wert im Lager")).toHaveCount(0);

  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  const answers: string[] = [];
  other.on("response", async (response) => {
    if (/\/apps\/[0-9a-f-]{36}/.test(response.url())) {
      answers.push(await response.text().catch(() => ""));
    }
  });
  await other.goto(app.path);
  await expect(region(other, "Knappe Weine")).toContainText("2");
  await expect(region(other, "Bestand nach Rebsorte")).toContainText("176");
  await expect(region(other, "Wert im Lager")).toHaveCount(0);
  await expect(other.getByText("fehlt")).toHaveCount(0);
  answers.push(await (await context.request.get(app.path)).text());
  expect(answers.length).toBeGreaterThan(2);
  for (const answer of answers) {
    for (const word of [
      ...Object.values(SECRET),
      ...[store.base, store.table.wines, store.field.worth],
      ...["Wert im Lager", "Lagerwert", "fehlt etwas", "Verwalter"],
    ]) {
      expect(answer).not.toContain(word);
    }
  }
  // Not to the base, which does not exist for the colleague.
  await expect(
    other.getByRole("link", { name: "App verlassen" }),
  ).toHaveAttribute("href", `/workspaces/${member.workspace.id}/geteilt`);
  await context.close();
});

test("does not exist for anybody without access, whatever the reason", async ({
  browser,
  page,
  member,
  colleague,
}) => {
  await member.signIn();
  const store = await addStore(page, member);
  const app = await addLager(page, store);
  const draft = await store.addApp("Entwurf", app.pages, false);
  const context = await browser.newContext({ baseURL: baseUrl });
  await colleague.signIn(context);
  const other = await context.newPage();
  const elsewhere = member.addWorkspace();
  const block = (app.pages[0]!.blocks as { id: string }[])[0]!.id;
  const unknown = `/workspaces/${member.workspace.id}/apps/${randomUUID()}`;

  const seen = async (path: string) => {
    const response = await other.goto(path);
    // The text can come in after the page has loaded.
    await expect(
      other.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
    return [
      response!.status(),
      await other.title(),
      await other.locator("body").innerText(),
    ];
  };
  /** Page, entries and files are the same as those of an app that never was. */
  const expectNothing = async () => {
    const nothing = await seen(unknown);
    expect(nothing[0]).toBe(404);
    expect(nothing[2]).toContain("Nicht gefunden");
    for (const path of [
      app.path,
      `${app.path}/${app.pages[1]!.id}`,
      app.inWorkspace,
      draft.path,
      app.inWorkspace.replace(member.workspace.id, elsewhere.id),
    ]) {
      expect(await seen(path), path).toEqual(nothing);
    }
    const api = `/api/v1/apps/${app.id}/pages/${app.pages[0]!.id}/blocks/${block}`;
    for (const path of [
      `/api/v1/apps/${app.id}`,
      `${api}/chart`,
      `${api}/entries`,
      `${api}/entries/${randomUUID()}/files/${randomUUID()}/content`,
    ]) {
      const answer = await context.request.get(path);
      expect(answer.status(), path).toBe(404);
    }
  };

  // A member of the workspace who has nothing to do with the base.
  await expectNothing();
  const { id, version } = await send(
    page,
    "POST",
    `${store.at}/apps/${app.id}/access`,
    { accountId: colleague.userId, level: "view" },
  );
  colleague.becomeGuest();
  await goTo(other, app.path);
  await expect(region(other, "Knappe Weine")).toContainText("2");
  // Neither under another address nor with a page that is none.
  const nothing = await seen(unknown);
  for (const path of [
    app.inWorkspace.replace(member.workspace.id, elsewhere.id),
    `${app.path}/${partId()}`,
    draft.path,
  ]) {
    expect(await seen(path), path).toEqual(nothing);
  }
  await send(
    page,
    "DELETE",
    `${store.at}/apps/${app.id}/access/${id}`,
    undefined,
    version,
  );
  await expectNothing();

  // Somebody of another workspace, who may see everything there.
  const role = `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'admin')`;
  sql(`DELETE FROM app.project_member WHERE user_id = '${colleague.userId}';
DELETE FROM app.workspace_member WHERE user_id = '${colleague.userId}';
INSERT INTO app.workspace_member (workspace_id, user_id, role_id) VALUES ('${elsewhere.id}', '${colleague.userId}', ${role});`);
  await expectNothing();
  sql(
    `DELETE FROM app.workspace_member WHERE user_id = '${colleague.userId}';`,
  );
  await expectNothing();

  // Deleted, it is the same for whoever manages the base.
  expect((await page.goto(app.path))!.status()).toBe(200);
  const { management } = await send<{ management: { version: number } }>(
    page,
    "GET",
    `${store.at}/apps/${app.id}`,
  );
  await send(
    page,
    "DELETE",
    `${store.at}/apps/${app.id}`,
    undefined,
    management.version,
  );
  for (const path of [app.path, draft.path, unknown]) {
    expect((await page.goto(path))!.status(), path).toBe(404);
    await expect(
      page.getByRole("heading", { name: "Nicht gefunden" }),
    ).toBeVisible();
  }
  await context.close();
});
