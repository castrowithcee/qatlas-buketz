import { createECDH, randomBytes, randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { baseUrl, psqlSession } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  openBeside,
  sql,
  test as base,
} from "./fixtures";
import { saveMark } from "./save-mark";

// The headless shell of Chromium knows no notifications, its full build does.
const test = base.extend<object, { channel: string | undefined }>({
  channel: [
    async ({ browserName }, provide) =>
      provide(browserName === "chromium" ? "chromium" : undefined),
    { scope: "worker" },
  ],
});

const SETTINGS = "/hinweise/einstellungen";
const SUBSCRIBED = "test.push";

/**
 * No push service can be reached from a test: subscribing gives a subscription that is made up, and
 * valid. Whether the browser holds one is kept in localStorage, for all its windows.
 */
async function fakePushService(context: BrowserContext) {
  const curve = createECDH("prime256v1");
  curve.generateKeys();
  await context.addInitScript(
    ([key, subscription]) => {
      if (!("PushManager" in window)) return;
      const held = () =>
        localStorage.getItem(key)
          ? {
              endpoint: subscription.endpoint,
              toJSON: () => subscription,
              unsubscribe: async () => {
                localStorage.removeItem(key);
                return true;
              },
            }
          : null;
      PushManager.prototype.getSubscription = async () =>
        held() as unknown as PushSubscription | null;
      PushManager.prototype.subscribe = async () => {
        localStorage.setItem(key, "1");
        return held() as unknown as PushSubscription;
      };
    },
    [
      SUBSCRIBED,
      {
        endpoint: `https://push.example.invalid/${randomUUID()}`,
        keys: {
          p256dh: curve.getPublicKey("base64url"),
          auth: randomBytes(16).toString("base64url"),
        },
      },
    ] as const,
  );
}

const isSubscribed = (page: Page) =>
  page.evaluate((key) => localStorage.getItem(key) !== null, SUBSCRIBED);

async function allow(page: Page) {
  const button = page.getByRole("button", { name: "Erlauben" });
  await hydrated(button);
  await button.click();
  await expect(
    page.getByText("Dieses Gerät bekommt Mitteilungen."),
  ).toBeVisible();
}

test("keeps what is chosen for each event", async ({ page, member }) => {
  await member.signIn();
  await page.goto("/hinweise");
  const gear = page.getByRole("link", { name: "Hinweise einstellen" });
  await hydrated(gear);
  await gear.click();

  const name = "Erwähnung in der App";
  const choice = page.getByRole("switch", { name });
  await hydrated(choice);
  await expect(choice).toHaveAttribute("aria-checked", "true");
  await choice.click();
  await expect(choice).toHaveAttribute("aria-checked", "false");
  await expect(saveMark(page)).toBeAttached();
  const again = await openBeside(page, SETTINGS);
  await expect(again.getByRole("switch", { name })).toHaveAttribute(
    "aria-checked",
    "false",
  );

  // A small phone with large text.
  await again.setViewportSize({ width: 375, height: 800 });
  await again.addStyleTag({ content: "html { font-size: 200% }" });
  expect(
    await again.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBeLessThanOrEqual(0);
});

test.describe("on a phone", () => {
  test.skip(
    ({ browserName }) => browserName !== "chromium",
    "push needs the permission and CDP of Chromium",
  );
  test.beforeEach(async ({ context }) => {
    await context.grantPermissions(["notifications"], {
      origin: new URL(baseUrl).origin,
    });
    await fakePushService(context);
  });

  test("shows a notification while the app is closed, which leads to the task", async ({
    context,
    page,
    member,
    colleague,
  }) => {
    const title = `Aufgabe ${member.workspace.name}`;
    const path = member.addTask(title);
    await member.signIn();
    await page.goto(SETTINGS);
    await allow(page);
    await expect(page.getByText(/Dieses Gerät$/)).toBeVisible();

    const id = randomUUID();
    sql(`INSERT INTO app.notification (id, account_id, event, events, task_id, actor_id)
SELECT '${id}', '${member.userId}', 'assignment', '{assignment}', '${path.split("/").at(-1)}', id
  FROM app.auth_user WHERE name = '${colleague.name}';`);

    // Listens from a window of its own, which is not of the app.
    const outside = await context.newPage();
    const session = await context.newCDPSession(outside);
    const registration = new Promise<string>((resolve) =>
      session.on("ServiceWorker.workerRegistrationUpdated", (event) => {
        const found = event.registrations.find(
          ({ scopeURL, isDeleted }) =>
            !isDeleted && scopeURL === new URL("/", baseUrl).href,
        );
        if (found) resolve(found.registrationId);
      }),
    );
    await session.send("ServiceWorker.enable");
    const registrationId = await registration;
    await page.close();
    await session.send("ServiceWorker.deliverPushMessage", {
      origin: new URL(baseUrl).origin,
      registrationId,
      data: JSON.stringify({
        id,
        title: colleague.name,
        body: `Dir zugewiesen: ${title}`,
        url: `/hinweise/${id}`,
      }),
    });

    const app = await context.newPage();
    await app.goto(SETTINGS);
    const shown = () =>
      app.evaluate(async () => {
        const worker = await navigator.serviceWorker.ready;
        return (await worker.getNotifications()).map(
          ({ title, body, tag, data }) => ({
            title,
            body,
            tag,
            url: (data as { url: string }).url,
          }),
        );
      });
    await expect.poll(shown).toEqual([
      {
        title: colleague.name,
        body: `Dir zugewiesen: ${title}`,
        tag: id,
        url: `/hinweise/${id}`,
      },
    ]);

    // A script cannot tap a notification: this is the page load that a tap makes.
    await app.goto((await shown())[0]!.url);
    await expect(app).toHaveURL(new RegExp(`${path}$`));
    expect(
      psqlSession(
        "postgres",
        `SELECT read_at IS NOT NULL FROM app.notification WHERE id = '${id}'`,
      ).trim(),
    ).toBe("t");
  });

  test("ends with removing the device and with signing out", async ({
    page,
    member,
  }) => {
    await member.signIn();
    await page.goto(SETTINGS);
    await allow(page);
    const devices = page.getByRole("list", { name: "Angemeldete Geräte" });
    await devices.getByRole("button", { name: / abmelden$/ }).click();
    await expect(devices).toHaveCount(0);
    await expect.poll(() => isSubscribed(page)).toBe(false);

    await allow(page);
    const account = await openBeside(page, "/konto/sicherheit");
    await page.close();
    const signOut = account
      .getByRole("main")
      .getByRole("button", { name: "Abmelden" });
    await hydrated(signOut);
    await signOut.click();
    await expect(account).toHaveURL(/\/anmelden$/);
    expect(await isSubscribed(account)).toBe(false);
  });

  test("does not stay for another account", async ({
    context,
    page,
    member,
    colleague,
  }) => {
    await member.signIn();
    await page.goto(SETTINGS);
    await allow(page);

    // Without signing out, as after cookies that are gone.
    await goTo(page, "about:blank");
    await context.clearCookies();
    await colleague.signIn();
    await page.goto(SETTINGS);
    await expect.poll(() => isSubscribed(page)).toBe(false);
    await expect(page.getByRole("button", { name: "Erlauben" })).toBeVisible();
    await expect(
      page.getByRole("list", { name: "Angemeldete Geräte" }),
    ).toHaveCount(0);
  });
});
