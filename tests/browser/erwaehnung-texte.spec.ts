import { randomUUID } from "node:crypto";
import { devices, type Page } from "@playwright/test";
import { baseUrl, psql, psqlSession, waitFor } from "../integration/stack";
import { expect, goTo, hydrated, test } from "./fixtures";
import { saveMark } from "./save-mark";

type Member = {
  userId: string;
  workspace: { id: string };
  project: { id: string; path: string };
};

async function add(
  page: Page,
  { project }: Member,
  kind: string,
  data: object,
) {
  const response = await page.request.post(
    `/api/v1/projects/${project.id}/${kind}`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data,
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}
const addPage = (page: Page, member: Member, title: string, content: string) =>
  add(page, member, "pages", {
    title,
    content,
    type: psql(
      "postgres",
      `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
    ),
  });
const contentOf = async (page: Page, id: string) =>
  (await page.request.get(`/api/v1/pages/${id}/content`)).text();

const saved = (page: Page) => expect(saveMark(page)).toBeAttached();
const bell = (page: Page) =>
  page
    .getByRole("navigation", { name: "Hauptnavigation" })
    .getByRole("link", { name: /^Hinweise/ });

/** Lets the worker tell now, as if nobody had written for a minute. */
async function rest(id: string) {
  const out = psqlSession(
    "postgres",
    `SET session_replication_role = replica;
UPDATE app.page_change SET created_at = created_at - interval '1 minute' WHERE page_id = '${id}';
UPDATE app.task_description_change SET created_at = created_at - interval '1 minute' WHERE task_id = '${id}';
UPDATE app.job SET run_at = now() WHERE type = 'notifications.mentions' AND key = '${id}' AND status = 'queued';`,
  );
  expect(out).not.toContain("ERROR");
  const told = await waitFor(
    async () =>
      psql(
        "postgres",
        `SELECT count(*) FROM app.notification WHERE COALESCE(task_id, page_id) = '${id}' AND event = 'mention'`,
      ),
    (count) => count !== "0",
    30_000,
    200,
  );
  expect(told).toBe("1");
}

/** Opens the notification of who is signed in now. */
async function follow(page: Page, title: string) {
  await goTo(page, "/hinweise");
  const entry = page
    .getByRole("list", { name: "Hinweise" })
    .getByRole("link", { name: new RegExp(title) });
  await hydrated(entry);
  await entry.click();
}

test("mentions somebody on a page with the keyboard, who gets to that block", async ({
  page,
  member,
  colleague,
}) => {
  const title = `Seite ${member.workspace.id.slice(0, 8)}`;
  await member.signIn();
  const id = await addPage(
    page,
    member,
    title,
    [...Array.from({ length: 60 }, (_, n) => `Absatz ${n}.`), "Ende."].join(
      "\n\n",
    ),
  );
  await page.goto(`${member.project.path}/dokumentation/${id}`);
  const field = page.getByRole("textbox", { name: "Inhalt der Seite" });
  await field.getByText("Ende.").click();
  await page.keyboard.press("End");
  // Typed and dropped again.
  await page.keyboard.type(" Bitte @Koll");
  const list = page.getByRole("listbox", { name: "Personen erwähnen" });
  await expect(
    list.getByRole("option", { name: colleague.name }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(list).toHaveCount(0);
  for (let n = 0; n < 5; n++) await page.keyboard.press("Backspace");
  await page.keyboard.type("@Koll");
  await expect(
    list.getByRole("option", { name: colleague.name }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("ansehen");
  const chip = field.locator('[data-kind="mention"]');
  await expect(chip).toHaveText(colleague.name);
  await expect
    .poll(() => contentOf(page, id))
    .toMatch(
      /Ende\. Bitte :mention\[Kollegin [^\]]+\]\{account="[^"]+"\} ansehen/,
    );
  await saved(page);
  await rest(id);

  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await goTo(page, "about:blank");
  await page.context().clearCookies();
  await colleague.signIn();
  await follow(page, title);
  await expect(page).toHaveURL(/#block-[a-z0-9]{12}$/);
  await expect(chip).toBeInViewport();
  await expect(bell(page)).toHaveAccessibleName("Hinweise");
});

test("mentions somebody in a description, and leads there", async ({
  page,
  member,
  colleague,
}) => {
  const title = `Aufgabe ${member.workspace.id.slice(0, 8)}`;
  await member.signIn();
  const id = await add(page, member, "tasks", { title, description: "Los." });
  const path = `${member.project.path}/aufgaben/${id}`;
  await page.goto(path);
  const field = page.getByRole("textbox", {
    name: "Beschreibung",
    exact: true,
  });
  await field.getByText("Los.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" @Koll");
  const list = page.getByRole("listbox", { name: "Personen erwähnen" });
  await expect(
    list.getByRole("option", { name: colleague.name }),
  ).toBeVisible();
  // Right away, as somebody who types fast. The sheet around it does not close with the list.
  await page.keyboard.press("Tab");
  await page.keyboard.type("macht es");
  await expect(field.locator('[data-kind="mention"]')).toHaveText(
    colleague.name,
  );
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`/api/v1/tasks/${id}`)).json()) as {
            description: string;
          }
        ).description,
    )
    .toMatch(/^Los\. :mention\[Person\]\{account="[^"]+"\} macht es$/);
  await saved(page);
  await rest(id);

  await goTo(page, "about:blank");
  await page.context().clearCookies();
  await colleague.signIn();
  await follow(page, title);
  await expect(page).toHaveURL(/#beschreibung$/);
  await expect(field.locator('[data-kind="mention"]')).toBeInViewport();
});

test.describe("on a phone", () => {
  test.use({
    viewport: devices["iPhone 13"].viewport,
    isMobile: true,
    hasTouch: true,
  });

  test("offers the people within the screen and takes a tap", async ({
    page,
    member,
    colleague,
  }) => {
    await member.signIn();
    const id = await addPage(page, member, "Handy", "Eins.");
    await page.goto(`${member.project.path}/dokumentation/${id}`);
    const field = page.getByRole("textbox", { name: "Inhalt der Seite" });
    await field.getByText("Eins.").tap();
    await page.keyboard.press("End");
    await page.keyboard.type(" @Koll");
    const option = page
      .getByRole("listbox", { name: "Personen erwähnen" })
      .getByRole("option", { name: colleague.name });
    await expect(option).toBeInViewport({ ratio: 0.9 });
    const box = (await option.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await option.tap();
    await expect(field.locator('[data-kind="mention"]')).toHaveText(
      colleague.name,
    );
    // The text keeps the focus.
    await page.keyboard.type("da");
    await expect(field).toContainText("da");
    await expect.poll(() => contentOf(page, id)).toContain(":mention[");
    await saved(page);
  });
});
