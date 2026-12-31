import { randomBytes, randomInt } from "node:crypto";
import type { Page } from "@playwright/test";
import { filesScanned } from "../integration/stack";
import { addStore, free, send } from "./apps";
import { expect, goTo, hydrated, test } from "./fixtures";
import { saveMark } from "./save-mark";

const HEADING = "Willkommen im Kundenportal";
const NOTE = "Noch kein Zugang? Ruf uns im Laden an.";
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const overflow = (page: Page) =>
  page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
/** Whether the picture behind the sign-in has arrived. */
const isPictureThere = (page: Page) =>
  expect
    .poll(() =>
      page
        .locator("[data-sign-in-background=file] img")
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBeGreaterThan(0);

test("the sign-in of an app is set up in the editor and shown to strangers once it is published", async ({
  browser,
  page,
  member,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await member.signIn();
  const store = await addStore(page, member);
  const app = await store.addApp("Kundenportal", [
    free("Bestellungen", "truck", []),
  ]);
  await page.goto(`${app.inWorkspace}/bearbeiten`);
  const entry = page.getByRole("link", { name: "Anmeldeseite" });
  await hydrated(entry);
  await entry.focus();
  await page.keyboard.press("Enter");
  const preview = page.getByRole("region", {
    name: "Vorschau der Anmeldeseite",
  });
  await expect(preview).toContainText("Kundenportal");
  await button(page, "Links").focus();
  await page.keyboard.press("Enter");
  await button(page, "Weinberg").click();
  await page.getByLabel("Überschrift").fill(HEADING);
  await page
    .getByLabel("Text darunter")
    .fill("Hier siehst du deine Bestellungen und unser Sortiment.");
  await page.getByLabel("Hinweis am Ende").fill(NOTE);
  await expect(preview).toContainText(HEADING);
  await expect(preview.locator("[data-sign-in-layout=left]")).toBeVisible();
  await button(page, "Handy").click();
  expect((await preview.boundingBox())!.width).toBeLessThanOrEqual(375);

  // A picture of its own is made small enough on the way.
  await button(page, "Rechner").click();
  const large = await page.screenshot({ type: "png" });
  await page.getByLabel("Eigenes Bild wählen").setInputFiles({
    ...{ name: "laden.png", mimeType: "image/png", buffer: large },
  });
  await expect(button(page, "Eigenes Bild")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await filesScanned(member.workspace.id);
  await isPictureThere(page);
  await expect(saveMark(page)).toBeAttached();

  const strangers = await browser.newContext({
    baseURL: new URL(page.url()).origin,
    viewport: { width: 1280, height: 800 },
    // An own budget for the limits per address.
    extraHTTPHeaders: {
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    },
  });
  try {
    const theirs = await strangers.newPage();
    await theirs.goto(app.path);
    await expect(
      theirs.getByRole("heading", { level: 1, name: "Kundenportal" }),
    ).toBeVisible();
    await expect(theirs.getByText(NOTE)).toHaveCount(0);

    await button(page, "Veröffentlichen").click();
    const sheet = page.getByRole("dialog", { name: "Veröffentlichen" });
    await expect(
      sheet.getByText(/^Die Anmeldeseite sieht danach/),
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Veröffentlichen" }).click();
    await expect(sheet).toHaveCount(0);

    for (const width of [1280, 375]) {
      await theirs.setViewportSize({ width, height: 800 });
      await goTo(theirs, app.path);
      await expect(
        theirs.getByRole("heading", { level: 1, name: HEADING }),
      ).toBeVisible();
      await expect(theirs.getByText(NOTE)).toBeVisible();
      await isPictureThere(theirs);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
    }

    // The longest heading there can be, on a phone, over a picture on every side.
    const heading = "Weinhandlungsbestellungen ".repeat(5).slice(0, 120).trim();
    const { id } = await send(page, "POST", `${store.at}/apps`, {
      name: "Lang",
      document: {
        ...{ version: 1, pages: [] },
        signIn: {
          ...{ layout: "center", showsSymbol: true, heading },
          background: { kind: "scene", name: "cellar" },
        },
      },
    });
    await send(page, "POST", `${store.at}/apps/${id}/publish`, { version: 1 });
    await goTo(theirs, `/a/${id}`);
    await expect(
      theirs.getByRole("heading", { level: 1, name: heading }),
    ).toBeVisible();
    expect(await overflow(theirs)).toBeLessThanOrEqual(0);
    await goTo(theirs, app.path);

    // The inputs are the usual ones: a wrong password says so, and the texts stay.
    const submit = button(theirs, "Anmelden");
    await hydrated(submit);
    await theirs
      .getByLabel("E-Mail", { exact: true })
      .fill(`${randomBytes(6).toString("hex")}@qatlas-one.test`);
    await theirs
      .getByLabel("Passwort", { exact: true })
      .fill(randomBytes(12).toString("hex"));
    await submit.click();
    await expect(
      theirs.getByText(/^Die Anmeldung ist fehlgeschlagen/),
    ).toBeVisible();
    await expect(theirs.getByText(NOTE)).toBeVisible();
  } finally {
    await strangers.close();
  }
});
