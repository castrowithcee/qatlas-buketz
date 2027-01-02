import { expect, type Page, type Request } from "@playwright/test";

/** Before a page is opened in which `push` is used. */
export const noteHearing = (page: Page) =>
  page.context().addInitScript(() => {
    const add = window.addEventListener.bind(window);
    window.addEventListener = (...args: Parameters<typeof add>) => {
      if (args[0] === "qatlas-one:navigation") {
        Object.assign(window, { hears: true });
      }
      add(...args);
    };
  });

/** A link counts as hydrated before the whole page does, and only then is a navigation heard. */
export const hearing = (page: Page) =>
  page.waitForFunction(() => "hears" in window);

/** What the app asks the router for, as a button of it does. */
export async function push(page: Page, path: string) {
  await hearing(page);
  await page.evaluate((path) => {
    const { next } = window as unknown as {
      next: { router: { push: (path: string) => void } };
    };
    next.router.push(path);
  }, path);
}

/** What appears while a page is still loading. */
export const formOf = (page: Page) => page.locator("[data-loading-spot] > div");

/** Keeps back the answers for other pages, all but those loaded ahead of a click. */
export async function holdPages(page: Page) {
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
