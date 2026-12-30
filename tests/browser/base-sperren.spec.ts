import { randomUUID } from "node:crypto";
import type { Browser, BrowserContext, Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  expect,
  goTo,
  hydrated,
  sql,
  test as base,
  type Member,
} from "./fixtures";

const NAME = "Weinkeller";
const NOTE = /Gegen versehentliche Änderungen gesperrt/;
const OTHERS = "Diese Base dürfen nur bestimmte Personen bearbeiten";
const AMONG = "Du gehörst zu den Personen, die hier bearbeiten dürfen";
const role = (key: string) =>
  `(SELECT id FROM app.role WHERE workspace_id IS NULL AND key = '${key}')`;
const headers = () => ({ Origin: baseUrl, "Idempotency-Key": randomUUID() });

/** The member manages the base, the colleague edits in it. */
function addWines({ workspace, userId }: Member, colleague?: string) {
  const [id, table, name, stock, entry] = Array.from({ length: 5 }, () =>
    randomUUID(),
  ) as [string, string, string, string, string];
  const place = `'${workspace.id}', '${id}', '${table}'`;
  const join = (user: string, key: string) =>
    `INSERT INTO app.place_member (place_id, workspace_id, kind, user_id, role_id) VALUES ('${id}', '${workspace.id}', 'base', '${user}', ${role(key)});`;
  sql(`INSERT INTO app.base (id, workspace_id, name) VALUES ('${id}', '${workspace.id}', '${NAME}');
${join(userId, "project_manager")}${colleague ? join(colleague, "project_editor") : ""}
INSERT INTO app.base_table (id, workspace_id, base_id, name, position) VALUES ('${table}', '${workspace.id}', '${id}', 'Weine', 1);
INSERT INTO app.base_field (id, workspace_id, base_id, table_id, name, type, position, number_format) VALUES
  ('${name}', ${place}, 'Name', 'text', 1, NULL), ('${stock}', ${place}, 'Bestand', 'number', 2, 'plain');
INSERT INTO app.base_entry (id, workspace_id, base_id, table_id, doc, position)
  VALUES ('${entry}', ${place}, '${JSON.stringify({ [name]: "Riesling", [stock]: 13 })}', 1);`);
  return {
    id,
    path: `/workspaces/${workspace.id}/bases/${id}/tabellen/${table}`,
    cell: (page: Page) => page.locator(`[data-cell="${entry}:${stock}"]`),
    send: async (page: Page, path: string, data: object) => {
      const response = await page.request.put(`/api/v1/bases/${id}/${path}`, {
        headers: headers(),
        data,
      });
      expect(response.status(), await response.text()).toBe(200);
    },
  };
}
const test = base.extend<{ wines: ReturnType<typeof addWines> }>({
  wines: async ({ member, colleague }, provide) => {
    await member.signIn();
    await provide(addWines(member, colleague.userId));
  },
});

/** Another account in a browser of its own. */
async function beside(
  browser: Browser,
  who: { signIn: (into?: BrowserContext) => Promise<void> },
  work: (page: Page) => Promise<void>,
) {
  const context = await browser.newContext({ baseURL: baseUrl });
  try {
    await who.signIn(context);
    await work(await context.newPage());
  } finally {
    await context.close();
  }
}
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const lockIn = (page: Page) => button(page, "Offen, sperren");
const unlockIn = (page: Page) => button(page, "Gesperrt, entsperren");
const add = (page: Page) => page.locator('[data-tip="Eintrag anlegen"]');

test("locks a base in every open window at once, and keeps what is being entered", async ({
  page,
  browser,
  colleague,
  wines,
}) => {
  await goTo(page, wines.path);
  await beside(browser, colleague, async (theirs) => {
    await goTo(theirs, wines.path);
    await expect(add(theirs)).toBeVisible();
    await hydrated(add(theirs));
    await wines.cell(theirs).dblclick();
    const input = theirs.getByRole("spinbutton", { name: /Bestand/ });
    await input.fill("99");

    // By keyboard alone, and the focus stays where it was.
    await hydrated(lockIn(page));
    await lockIn(page).focus();
    await page.keyboard.press("Enter");
    await expect(unlockIn(page)).toBeFocused();
    for (const each of [page, theirs]) {
      await expect(each.getByText(NOTE)).toBeVisible();
      await expect(add(each)).toHaveCount(0);
    }
    await expect(
      theirs.getByText(/Deine Eingabe ist nicht gespeichert/),
    ).toBeVisible();
    await expect(theirs.getByText("99", { exact: true })).toBeVisible();
    await expect(wines.cell(page)).toContainText("13");

    await button(theirs, "Entsperren").click();
    for (const each of [page, theirs]) {
      await expect(each.getByText(NOTE)).toHaveCount(0);
      await expect(add(each)).toBeVisible();
    }
  });
});

test("leaves a base to those who are entered", async ({
  page,
  browser,
  member,
  colleague,
  wines,
}) => {
  await goTo(page, wines.path);
  const arrow = button(page, "Festlegen, wer bearbeiten darf");
  await hydrated(arrow);
  await arrow.click();
  const window = page.getByRole("dialog", {
    name: `Wer darf „${NAME}“ bearbeiten?`,
  });
  await window.getByRole("radio", { name: /^Nur bestimmte Personen/ }).click();
  await expect(page.getByText(AMONG)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(window).toHaveCount(0);

  await beside(browser, colleague, async (theirs) => {
    await goTo(theirs, wines.path);
    await expect(theirs.getByText(OTHERS)).toBeVisible();
    await expect(add(theirs)).toHaveCount(0);
    await wines.send(page, "editors", {
      accounts: [member.userId, colleague.userId],
    });
    await expect(theirs.getByText(AMONG)).toBeVisible();
    await expect(add(theirs)).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 760 },
    isMobile: true,
    hasTouch: true,
  });

  test("fits beside the name, also with large text", async ({
    page,
    wines,
  }) => {
    await goTo(page, wines.path);
    for (const size of ["100%", "200%"]) {
      await page.evaluate((size) => {
        document.documentElement.style.fontSize = size;
      }, size);
      for (const [lock, protection] of [
        [lockIn(page), "locked"],
        [unlockIn(page), "none"],
      ] as const) {
        await expect(lock).toBeVisible();
        const box = (await lock.boundingBox())!;
        expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
        expect(box.x + box.width).toBeLessThanOrEqual(375);
        expect(
          await page.evaluate(
            () =>
              document.documentElement.scrollWidth -
              document.documentElement.clientWidth,
          ),
        ).toBeLessThanOrEqual(0);
        await wines.send(page, "protection", { protection });
      }
      await expect(lockIn(page)).toBeVisible();
    }
  });
});
