import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, hydrated, test } from "./fixtures";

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

/** What the app asks the router for, as a button of it does. */
const push = (page: Page, path: string) =>
  page.evaluate((path) => {
    const { next } = window as unknown as {
      next: { router: { push: (path: string) => void } };
    };
    next.router.push(path);
  }, path);

/** Keeps back the answers for other pages, all but those loaded ahead of a click. */
async function holdPages(page: Page) {
  let isHeld = true;
  let count = 0;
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
  };
}

/** Notes from now on whether a form was shown at all, and how long after the last click. */
const watchForms = (page: Page) =>
  page.evaluate(() => {
    const seen = { clicked: 0, after: [] as number[] };
    Object.assign(window, { seenForms: seen });
    addEventListener("click", () => (seen.clicked = performance.now()), true);
    let isShown = false;
    new MutationObserver(() => {
      const isNow =
        document.querySelector("[data-loading-spot]:not(:empty)") !== null;
      if (isNow && !isShown) {
        requestAnimationFrame(() =>
          seen.after.push(performance.now() - seen.clicked),
        );
      }
      isShown = isNow;
    }).observe(document.body, { childList: true, subtree: true });
  });
const seenForms = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { seenForms: { after: number[] } }).seenForms.after,
  );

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
      await expect(title).toBeVisible();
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
      expect(await title.boundingBox()).toEqual(before);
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

    test("goes back to a known page at once and to its place in it", async ({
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
      // The history takes the place from here.
      expect(await page.evaluate(() => window.scrollY)).toBe(at);
      first.release();
      await expect(
        page.getByRole("heading", { level: 1, name: "Meine Aufgaben" }),
      ).toBeInViewport();
      await expect(formOf(page)).toHaveCount(0);

      await watchForms(page);
      await page.goBack();
      await expect(
        page.getByRole("heading", { level: 1, name: project.name }),
      ).toBeAttached();
      await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(at);
      expect(await seenForms(page)).toEqual([]);

      // After a load of its own the browser knows nothing of the page before.
      await page.goForward();
      await expect(
        page.getByRole("heading", { level: 1, name: "Meine Aufgaben" }),
      ).toBeVisible();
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

    test("tells nothing of a place that is gone or not open to the account", async ({
      page,
      member,
    }) => {
      const { project, workspace } = member;
      const secret = `Geheim ${workspace.name}`;
      const closed = member.addProject(secret);
      member.loseProject(closed.id);
      await member.signIn();
      const gone = `/workspaces/${workspace.id}/projekte/${randomUUID()}`;
      for (const path of [closed.path, gone]) {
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
        await page.unrouteAll();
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

    for (const delay of [100, 300]) {
      test(`notes how long a click takes with ${delay} ms of network`, async ({
        page,
        member,
      }, info) => {
        const { project } = member;
        await member.signIn();
        await page.goto(project.path);
        await hydrated(areaOf(page, "Dateien"));
        await page.route(
          (url) => url.searchParams.has("_rsc"),
          async (route) => {
            await new Promise((done) => setTimeout(done, delay));
            await route.continue().catch(() => {});
          },
        );
        await watchForms(page);
        for (const area of ["Dateien", "Boards", "Dokumentation", "Aufgaben"]) {
          await areaOf(page, area).click();
          await expect(areaOf(page, area)).toHaveAttribute(
            "aria-current",
            "page",
          );
          await expect(page).toHaveURL(
            new RegExp(
              `${project.path}${area === "Aufgaben" ? "" : `/${area.toLowerCase()}`}$`,
            ),
          );
          await expect(formOf(page)).toHaveCount(0);
        }
        // Only noted: how fast a runner draws says nothing about the app.
        const after = (await seenForms(page)).map(Math.round);
        info.annotations.push({
          type: "ms from click to form",
          description: after.join(", "),
        });
        console.log(
          `${width} px, ${delay} ms: form after ${after.join(", ")} ms`,
        );
      });
    }
  });
}

test("does not move its forms where less motion is asked for", async ({
  page,
  member,
}) => {
  await member.signIn();
  for (const [reducedMotion, name] of [
    ["no-preference", "bone"],
    ["reduce", "none"],
  ] as const) {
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
    await page.unrouteAll();
  }
});
