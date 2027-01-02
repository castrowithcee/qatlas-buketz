import type { Page } from "@playwright/test";

/** What the app asks the router for, as a button of it does. */
export const push = (page: Page, path: string) =>
  page.evaluate((path) => {
    const { next } = window as unknown as {
      next: { router: { push: (path: string) => void } };
    };
    next.router.push(path);
  }, path);

/** What appears while a page is still loading. */
export const formOf = (page: Page) => page.locator("[data-loading-spot] > div");

/** Keeps back the answers for other pages, all but those loaded ahead of a click. */
export async function holdPages(page: Page) {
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
