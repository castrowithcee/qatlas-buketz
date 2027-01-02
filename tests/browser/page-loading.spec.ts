import { randomUUID } from "node:crypto";
import type { Locator, Page, Request } from "@playwright/test";
import { expect, hydrated, sql, test, type Member } from "./fixtures";

const WIDTHS = [390, 1280];

const formOf = (page: Page) => page.locator("[data-loading-spot] > div");
const barOf = (page: Page) =>
  page.getByRole("navigation", { name: "Hauptnavigation" });
const areaOf = (page: Page, name: string) =>
  page
    .getByRole("navigation", { name: "Projektbereiche" })
    .getByRole("link", { name, exact: true });

const TASK = "Fundament prüfen";
const taskOf = (page: Page) =>
  page.locator("main").locator("a", { hasText: TASK }).first();

// A link counts as hydrated before the whole page does, and only then is a navigation heard.
test.beforeEach(({ page }) =>
  page.context().addInitScript(() => {
    const add = window.addEventListener.bind(window);
    window.addEventListener = (...args: Parameters<typeof add>) => {
      if (args[0] === "qatlas-one:navigation") {
        Object.assign(window, { hears: true });
      }
      add(...args);
    };
  }),
);

/** What the app asks the router for, as a button of it does. */
async function push(page: Page, path: string) {
  await page.waitForFunction(() => "hears" in window);
  await page.evaluate((path) => {
    const { next } = window as unknown as {
      next: { router: { push: (path: string) => void } };
    };
    next.router.push(path);
  }, path);
}

/** Keeps back the answers for other pages, all but those loaded ahead of a click. */
async function holdPages(page: Page) {
  let isHeld = true;
  let count = 0;
  const asked: Request[] = [];
  page.on("request", (request) => asked.push(request));
  const { promise, resolve } = Promise.withResolvers<void>();
  await page.route(
    (url) => url.searchParams.has("_rsc"),
    async (route) => {
      if (route.request().headers()["next-router-prefetch"] === undefined) {
        count++;
        if (isHeld) await promise;
      }
      // The router gives up a request when another click follows.
      await route.continue().catch(() => {});
    },
  );
  return {
    asked: () => count,
    release: () => {
      isHeld = false;
      resolve();
    },
    /** Waits for the answers, because WebKit lets one that is still coming in cut off what the test opens next. */
    end: async (url: RegExp) => {
      await expect(page).toHaveURL(url);
      await Promise.all(
        asked
          .filter((one) => one.url().includes("_rsc="))
          .map(async (one) => (await one.response())?.finished()),
      ).catch(() => {});
      await page.unrouteAll();
    },
  };
}

/** A teamspace, a base and a board that the account may edit. */
function addPlaces({ workspace, project, userId }: Member) {
  const [teamspace, base, table, board, wiki] = Array.from({ length: 5 }, () =>
    randomUUID(),
  );
  const join = (kind: string, id: string) =>
    `('${id}', '${workspace.id}', '${kind}', '${userId}', (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_editor'))`;
  sql(`BEGIN;
INSERT INTO app.teamspace (id, workspace_id, name) VALUES ('${teamspace}', '${workspace.id}', 'Werkstatt');
INSERT INTO app.base (id, workspace_id, name) VALUES ('${base}', '${workspace.id}', 'Lager');
INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id)
  VALUES ${join("teamspace", teamspace!)}, ${join("base", base!)};
INSERT INTO app.base_table (id, workspace_id, base_id, name, position)
  VALUES ('${table}', '${workspace.id}', '${base}', 'Geräte', 1);
INSERT INTO app.base_field (workspace_id, base_id, table_id, name, type, position)
  VALUES ('${workspace.id}', '${base}', '${table}', 'Name', 'text', 1);
INSERT INTO app.board (id, workspace_id, place_id, name) VALUES ('${board}', '${workspace.id}', '${project.id}', 'Plan');
INSERT INTO app.page (id, workspace_id, place_id, position, title, created_by)
  VALUES ('${wiki}', '${workspace.id}', '${teamspace}', 1, 'Anleitung', '${userId}');
INSERT INTO app.page_version (page_id, workspace_id, number, title, content, created_by)
  VALUES ('${wiki}', '${workspace.id}', 1, 'Anleitung', '', '${userId}');
COMMIT;`);
  const here = `/workspaces/${workspace.id}`;
  return {
    teamspace: `${here}/wissen/${teamspace}`,
    wiki: `${here}/wissen/${teamspace}/seiten/${wiki}`,
    table: `${here}/bases/${base}/tabellen/${table}`,
    board: `${here}/boards/${board}`,
  };
}

for (const width of WIDTHS) {
  test.describe(`at ${width} pixels`, () => {
    test.use({ viewport: { width, height: 800 } });

    test("shows the next page before its answer", async ({ page, member }) => {
      const { project, workspace } = member;
      member.addTask(TASK, { own: true });
      await member.signIn();
      await page.goto(project.path);
      const mine = barOf(page).getByRole("link", { name: /^Meine Aufgaben/ });
      await hydrated(mine);
      const pages = await holdPages(page);

      await mine.click();
      await expect(formOf(page)).toBeVisible();
      await expect(formOf(page)).toContainText("Meine Aufgaben");
      await expect(page.getByText("Seite wird geladen")).toBeAttached();
      // The old page is out of sight and out of reach, but still there.
      const old = taskOf(page);
      await expect(old).toBeAttached();
      await expect(old).toBeHidden();
      await expect(page).toHaveURL(new RegExp(`${project.path}$`));
      pages.release();

      await expect(
        page.getByRole("heading", { level: 1, name: "Meine Aufgaben" }),
      ).toBeVisible();
      await expect(formOf(page)).toHaveCount(0);
      await expect(page).toHaveURL(
        new RegExp(`/workspaces/${workspace.id}/aufgaben$`),
      );
      await expect(page.getByText("Seite wird geladen")).toHaveCount(0);
    });

    test("keeps head and tabs within a project and follows a second click", async ({
      page,
      member,
    }) => {
      const { project } = member;
      await member.signIn();
      await page.goto(project.path);
      await hydrated(areaOf(page, "Dateien"));
      const pages = await holdPages(page);
      const title = page.getByRole("heading", { level: 1, name: project.name });
      const before = await title.boundingBox();

      await areaOf(page, "Dateien").click();
      await expect(formOf(page)).toBeVisible();
      await expect(areaOf(page, "Dateien")).toHaveAttribute(
        "aria-current",
        "page",
      );
      expect(await title.boundingBox()).toEqual(before);
      await areaOf(page, "Boards").click();
      await expect(areaOf(page, "Boards")).toHaveAttribute(
        "aria-current",
        "page",
      );
      await expect(formOf(page)).toBeVisible();
      pages.release();

      await expect(page).toHaveURL(new RegExp(`${project.path}/boards$`));
      await expect(formOf(page)).toHaveCount(0);
      await expect(
        page.getByRole("main").getByText("Noch kein Board"),
      ).toBeVisible();
      await expect(areaOf(page, "Boards")).toHaveAttribute(
        "aria-current",
        "page",
      );
    });

    test("changes the presentation below the bar, and nothing for a filter or a task", async ({
      page,
      member,
    }) => {
      const { project } = member;
      const task = member.addTask(TASK);
      await member.signIn();
      await page.goto(project.path);
      await hydrated(areaOf(page, "Dateien"));
      const pages = await holdPages(page);
      const views = page.getByRole("navigation", { name: "Ansichten" });
      const shown = taskOf(page);

      for (const path of [`${project.path}?sortierung=titel`, task]) {
        const asked = pages.asked();
        await push(page, path);
        await expect.poll(pages.asked).toBeGreaterThan(asked);
        // Much longer than a form takes to appear.
        await page.waitForTimeout(400);
        await expect(formOf(page)).toHaveCount(0);
        await expect(shown).toBeVisible();
      }

      await push(page, `${project.path}?darstellung=kanban`);
      await expect(formOf(page)).toBeVisible();
      await expect(views).toBeVisible();
      await expect(shown).toBeHidden();
      pages.release();
      await expect(
        page.getByRole("heading", { name: "Kanban" }),
      ).toBeAttached();
      await expect(formOf(page)).toHaveCount(0);
      await expect(shown).toBeVisible();
    });

    test("keeps the position in the old page, and has a form on the way back", async ({
      page,
      member,
    }) => {
      const { project, workspace } = member;
      for (let at = 0; at < 40; at++) member.addTask(`Aufgabe ${at}`);
      await member.signIn();
      await page.goto(project.path);
      await hydrated(areaOf(page, "Dateien"));
      await page.evaluate(() => window.scrollTo(0, 600));
      const at = await page.evaluate(() => window.scrollY);
      expect(at).toBeGreaterThan(300);

      const first = await holdPages(page);
      await push(page, `/workspaces/${workspace.id}/aufgaben`);
      await expect(formOf(page)).toBeInViewport();
      // The history takes the position from here.
      expect(await page.evaluate(() => window.scrollY)).toBe(at);
      first.release();
      await expect(
        page.getByRole("heading", { level: 1, name: "Meine Aufgaben" }),
      ).toBeInViewport();
      await expect(formOf(page)).toHaveCount(0);
      await first.end(/\/aufgaben$/);

      // Otherwise the router may still have the page before, and shows that at once.
      await page.reload();
      await hydrated(
        barOf(page).getByRole("link", { name: /^Meine Aufgaben/ }),
      );
      const second = await holdPages(page);
      await page.goBack();
      await expect(formOf(page)).toBeVisible();
      await expect(formOf(page)).toContainText(project.name);
      second.release();
      await expect(
        page.getByRole("heading", { level: 1, name: project.name }),
      ).toBeAttached();
      await expect(formOf(page)).toHaveCount(0);
    });

    test("has a form for every area, and names stay where they are", async ({
      page,
      member,
    }) => {
      const here = `/workspaces/${member.workspace.id}`;
      const places = addPlaces(member);
      await member.signIn();
      await page.goto(member.project.path);
      await hydrated(areaOf(page, "Dateien"));
      /** Of what both show, a form and then its page. */
      const nameIn = (content: Locator, name: string) =>
        content
          .getByText(name, { exact: true })
          .filter({ visible: true })
          .first();
      for (const [path, name] of [
        [`${here}/wissen`, "Wissen"],
        [places.teamspace, "Werkstatt"],
        [places.wiki, "Werkstatt"],
        [`${here}/bases`, "Bases"],
        [places.table, "Lager"],
        [`${here}/boards`, "Boards"],
        [places.board],
        [`${here}/dateien`, "Dateien"],
        [`${here}/chat`],
        ["/hinweise", "Hinweise"],
        ["/papierkorb", "Papierkorb"],
        [`${here}/gruppen`, "Gruppen"],
        ["/konto", "Profil"],
        ["/konto/sicherheit", "Sicherheit"],
      ] as const) {
        await test.step(path, async () => {
          const pages = await holdPages(page);
          await push(page, path);
          const form = formOf(page);
          await expect(form).toBeVisible();
          const before = name && (await nameIn(form, name).boundingBox());
          pages.release();
          await expect(page).toHaveURL(new RegExp(`${path}$`));
          await expect(form).toHaveCount(0);
          if (name) {
            const at = await nameIn(page.locator("main"), name).boundingBox();
            expect.soft(at?.x, name).toBeCloseTo(before!.x, 0);
            expect.soft(at?.y, name).toBeCloseTo(before!.y, 0);
          }
          await pages.end(new RegExp(`${path}$`));
        });
      }
    });

    test("takes what is typed into the search before the page is there", async ({
      page,
      member,
    }) => {
      await member.signIn();
      await page.goto(member.project.path);
      await hydrated(areaOf(page, "Dateien"));
      const fieldIn = (content: Locator) =>
        content.getByRole("textbox", { name: "Alles durchsuchen" });

      const first = await holdPages(page);
      await push(page, "/suche");
      await fieldIn(formOf(page)).click();
      await page.keyboard.type("Verworfen");
      // Given up for the page that is shown.
      await push(page, member.project.path);
      await expect(formOf(page)).toHaveCount(0);
      first.release();
      await first.end(new RegExp(`${member.project.path}$`));

      const second = await holdPages(page);
      await push(page, "/suche");
      const early = fieldIn(formOf(page));
      await expect(early).toHaveValue("");
      await early.click();
      await page.keyboard.type("Fundment");
      for (let left = 0; left < 4; left++) {
        await page.keyboard.press("ArrowLeft");
      }
      await page.keyboard.type("a");
      second.release();
      await expect(formOf(page)).toHaveCount(0);
      const field = fieldIn(page.locator("main"));
      await expect(field).toBeFocused();
      await expect(field).toHaveValue("Fundament");
      expect(
        await field.evaluate((node: HTMLInputElement) => node.selectionStart),
      ).toBe(5);
      await expect(page).toHaveURL(/\/suche\?q=Fundament$/);
    });

    test("tells nothing of a place that is gone or not open to the account", async ({
      context,
      member,
    }) => {
      const { project, workspace } = member;
      const secret = `Geheim ${workspace.name}`;
      const closed = member.addProject(secret);
      member.loseProject(closed.id);
      const gone = member.addProject(`${secret} gelöscht`);
      sql(
        `INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by) VALUES ('${gone.id}', '${workspace.id}', 'project', '${member.userId}');`,
      );
      await member.signIn();
      for (const { path } of [closed, gone]) {
        const page = await context.newPage();
        await page.goto(project.path);
        await hydrated(areaOf(page, "Dateien"));
        const pages = await holdPages(page);
        await push(page, path);
        await expect(formOf(page)).toBeVisible();
        await expect(formOf(page).locator("h1")).toHaveCount(0);
        expect(await page.content()).not.toContain(secret);
        pages.release();
        await expect(
          page.getByRole("heading", { level: 1, name: "Nicht gefunden" }),
        ).toBeVisible();
        await expect(formOf(page)).toHaveCount(0);
        expect(await page.content()).not.toContain(secret);
        await page.close();
      }
    });

    test("leads to the sign-in once the session has ended", async ({
      page,
      member,
    }) => {
      await member.signIn();
      await page.goto(member.project.path);
      await hydrated(areaOf(page, "Dateien"));
      const pages = await holdPages(page);
      await page.context().clearCookies();
      await areaOf(page, "Dateien").click();
      await expect(formOf(page)).toBeVisible();
      pages.release();
      await expect(page).toHaveURL(/\/anmelden/);
      await expect(
        page.getByRole("button", { name: "Anmelden" }),
      ).toBeVisible();
      await expect(formOf(page)).toHaveCount(0);
    });
  });
}

for (const [reducedMotion, name] of [
  ["no-preference", "bone"],
  ["reduce", "none"],
] as const) {
  test(`draws its forms with ${reducedMotion} for motion`, async ({
    page,
    member,
  }) => {
    await member.signIn();
    await page.emulateMedia({ reducedMotion });
    await page.goto(member.project.path);
    await hydrated(areaOf(page, "Dateien"));
    const pages = await holdPages(page);
    await areaOf(page, "Dateien").click();
    await expect(formOf(page).locator("[data-bone]:visible").first()).toHaveCSS(
      "animation-name",
      name,
    );
    pages.release();
    await expect(formOf(page)).toHaveCount(0);
  });
}
