import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import { expect, test } from "./fixtures";

const app = new URL("/anmelden", baseUrl).href;
const FRAME = `<!doctype html><title>Frame</title><iframe src="${app}" width="600" height="600"></iframe>`;

/** What the app shows in the frame of the page at this address. */
async function framed(page: Page, address: string) {
  const asked = page.waitForRequest(app);
  // Done when the frame is, whether it shows the app or not.
  await page.goto(address);
  await asked;
  return page
    .frameLocator("iframe")
    .getByRole("button", { name: "Anmelden", exact: true });
}

test("stands in a frame of its own address", async ({ page }) => {
  const address = new URL("/frame-of-a-test", baseUrl).href;
  await page.route(address, (route) =>
    route.fulfill({ contentType: "text/html", body: FRAME }),
  );
  await expect(await framed(page, address)).toBeVisible();
});

test("stands in no frame of another origin, not even on the same host", async ({
  page,
}) => {
  const server = createServer((_, response) =>
    response.setHeader("Content-Type", "text/html").end(FRAME),
  );
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const { port } = server.address() as AddressInfo;
    await expect(await framed(page, `http://127.0.0.1:${port}/`)).toHaveCount(
      0,
    );
  } finally {
    server.closeAllConnections();
    server.close();
  }
});
