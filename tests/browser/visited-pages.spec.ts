import type { Page } from "@playwright/test";
import { expect, hydrated, sql, test, type Member } from "./fixtures";
import { formOf, holdPages, noteHearing, push } from "./held-pages";

const TASK = "Fundament prüfen";
const OTHER = "Nebengebäude";

const keptOf = (page: Page) => page.locator("[data-kept-page]");
const titleOf = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name });
const top = (page: Page) => page.evaluate(() => window.scrollY);

/**
 * Opens the project of the member, and from there another one. Each of them is read once more as soon as its changes
 * are followed; only after that the browser has settled.
 */
async function leaveProject(page: Page, member: Member) {
  const other = member.addProject(OTHER);
  let answers = 0;
  page.on("response", (response) => {
    const { url, headers } = {
      url: response.url(),
      headers: response.request().headers(),
    };
    if (url.includes("_rsc=") && !headers["next-router-prefetch"]) answers++;
  });
  await page.goto(member.project.path);
  await expect(page.getByRole("link", { name: TASK })).toBeVisible();
  await expect.poll(() => answers).toBeGreaterThanOrEqual(1);
  return {
    other,
    async leave() {
      const before = answers;
      await push(page, other.path);
      await expect(titleOf(page, OTHER)).toBeVisible();
      await expect.poll(() => answers).toBeGreaterThanOrEqual(before + 2);
    },
  };
}

test.beforeEach(({ page }) => noteHearing(page));

test("shows a project as it was left, then what changed there, and follows its links", async ({
  page,
  member,
}) => {
  const { project } = member;
  member.addTask(TASK);
  await member.signIn();
  const { leave } = await leaveProject(page, member);
  await leave();
  member.renameTask(TASK, "Fundament gießen");

  const first = await holdPages(page);
  await push(page, project.path);
  await expect(keptOf(page).getByText(TASK)).toBeVisible();
  await expect(titleOf(page, project.name)).toHaveCount(0);
  first.release();
  await expect(
    page.getByRole("link", { name: "Fundament gießen" }),
  ).toBeVisible();
  await expect(keptOf(page)).toHaveCount(0);
  await expect(page.getByText(TASK)).toHaveCount(0);
  await page.unrouteAll();

  await leave();
  const second = await holdPages(page);
  await push(page, project.path);
  const link = keptOf(page).getByText("Fundament gießen").first();
  await expect(link).toBeVisible();
  const { x, y, width, height } = (await link.boundingBox())!;
  await page.mouse.click(x + width / 2, y + height / 2);
  second.release();
  await expect(page.getByRole("dialog", { name: "Aufgabe" })).toContainText(
    "Fundament gießen",
  );
  await expect(page).toHaveURL(new RegExp(`${project.path}/aufgaben/`));
});

test("shows a task as it was left, and closes it before its answer", async ({
  page,
  member,
}) => {
  const { project } = member;
  const path = member.addTask(TASK);
  await member.signIn();
  await leaveProject(page, member);
  const link = page.getByRole("main").getByRole("link", { name: TASK });
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  const copy = page.locator("[data-kept-item]");
  // WebKit gives a link that is clicked no focus.
  await link.press("Enter");
  await expect(sheet).toContainText(TASK);
  // Given up before it is there, nothing would be kept of it.
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(link).toBeFocused();

  const first = await holdPages(page);
  await link.press("Enter");
  await expect(copy.getByText(TASK).first()).toBeVisible();
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(copy).toHaveCount(0);
  await expect(link).toBeVisible();
  first.release();
  // Long enough for the answer of the task that nobody waits for any more.
  await page.waitForTimeout(1_000);
  await expect(page.locator("dialog[data-open-as]")).toHaveCount(0);
  await expect(link).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`${project.path}$`));
  await page.unrouteAll();

  const second = await holdPages(page);
  await link.press("Enter");
  await expect(copy.getByText(TASK).first()).toBeVisible();
  member.renameTask(TASK, "Fundament gießen");
  second.release();
  await expect(sheet).toContainText("Fundament gießen");
  await expect(copy).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`${path}$`));
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(
    page.getByRole("main").getByRole("link", { name: /^Fundament/ }),
  ).toBeFocused();
});

test("goes back to where a project was left", async ({ page, member }) => {
  member.addTask(TASK);
  for (let at = 0; at < 40; at++) member.addTask(`Aufgabe ${at}`);
  await member.signIn();
  const { leave } = await leaveProject(page, member);
  await page.evaluate(() => window.scrollTo(0, 600));
  const at = await top(page);
  expect(at).toBeGreaterThan(300);
  await leave();
  await expect.poll(() => top(page)).toBe(0);

  const pages = await holdPages(page);
  await page.goBack();
  await expect(keptOf(page)).toBeVisible();
  expect(await keptOf(page).evaluate((kept) => kept.scrollTop)).toBe(at);
  pages.release();
  await expect(titleOf(page, member.project.name)).toBeAttached();
  await expect(keptOf(page)).toHaveCount(0);
  await expect.poll(() => top(page)).toBe(at);
});

for (const how of ["lost", "deleted"] as const) {
  test(`shows nothing of a project that was ${how}`, async ({
    page,
    member,
  }) => {
    const { project, workspace, userId } = member;
    member.addTask(TASK);
    await member.signIn();
    const { leave } = await leaveProject(page, member);
    await leave();
    const inSidebar = page
      .getByRole("navigation", { name: "Hauptnavigation" })
      .getByRole("link", { name: project.name });
    await expect(inSidebar).toBeVisible();
    if (how === "lost") member.loseProject();
    else {
      // Without the operation of the app its loss has to be told here.
      sql(`BEGIN;
INSERT INTO app.trashed_place (place_id, workspace_id, kind, deleted_by) VALUES ('${project.id}', '${workspace.id}', 'project', '${userId}');
SELECT app.append_change('${workspace.id}', '${project.id}', 'project', '${project.id}', 'access_lost', NULL, '${userId}');
COMMIT;`);
    }
    await expect(inSidebar).toHaveCount(0);

    const pages = await holdPages(page);
    if (how === "lost") await page.goBack();
    else await push(page, project.path);
    await expect(formOf(page)).toBeVisible();
    await expect(keptOf(page)).toHaveCount(0);
    await expect(page.getByText(TASK)).toHaveCount(0);
    pages.release();
    await expect(titleOf(page, "Nicht gefunden")).toBeVisible();
  });
}

test("shows nothing once another account is signed in", async ({
  page,
  member,
  colleague,
}) => {
  const { project } = member;
  member.addTask(TASK);
  await member.signIn();
  const { leave } = await leaveProject(page, member);
  await leave();
  await colleague.signIn();
  const theirs = await page.context().newPage();
  await theirs.goto(project.path);
  await hydrated(theirs.getByRole("link", { name: TASK }));

  const pages = await holdPages(page);
  await push(page, project.path);
  await expect(formOf(page)).toBeVisible();
  await expect(keptOf(page)).toHaveCount(0);
  pages.release();
  await expect(page.getByRole("link", { name: TASK })).toBeVisible();
});

for (const where of ["this", "another"] as const) {
  test(`shows nothing after signing out in ${where} tab`, async ({
    page,
    member,
  }) => {
    member.addTask(TASK);
    await member.signIn();
    const { leave } = await leaveProject(page, member);
    await leave();
    const signOut = (tab: Page) =>
      tab
        .getByRole("main")
        .getByRole("button", { name: "Abmelden", exact: true });
    if (where === "this") {
      await push(page, "/konto/sicherheit");
      await signOut(page).click();
      await expect(page).toHaveURL(/\/anmelden/);
      const asked = page.waitForResponse((response) =>
        response.url().includes(member.project.path),
      );
      // Back to the project, over the settings and the other project. The load would end a longer call.
      await page.evaluate(() => void setTimeout(() => history.go(-3)));
      await asked;
    } else {
      const tab = await page.context().newPage();
      await tab.goto("/konto/sicherheit");
      await hydrated(signOut(tab));
      await signOut(tab).click();
      await expect(tab).toHaveURL(/\/anmelden/);
      const pages = await holdPages(page);
      await page.goBack();
      await expect(formOf(page)).toBeVisible();
      await expect(keptOf(page)).toHaveCount(0);
      pages.release();
    }
    await expect(page).toHaveURL(/\/anmelden/);
    await expect(page.getByText(TASK)).toHaveCount(0);
  });
}

test("keeps only the pages that were left last", async ({ page, member }) => {
  member.addTask(TASK, { own: true });
  await member.signIn();
  const { other, leave } = await leaveProject(page, member);
  await leave();
  const mine = `/workspaces/${member.workspace.id}/aufgaben`;
  for (let at = 0; at < 50; at++) {
    await push(page, `${mine}?besuch=${at}`);
    await expect(page).toHaveURL(new RegExp(`besuch=${at}$`));
  }
  const pages = await holdPages(page);
  await push(page, member.project.path);
  await expect(formOf(page)).toBeVisible();
  await expect(keptOf(page)).toHaveCount(0);
  pages.release();
  await expect(titleOf(page, member.project.name)).toBeVisible();
  await page.unrouteAll();

  await push(page, other.path);
  await expect(titleOf(page, OTHER)).toBeVisible();
  const again = await holdPages(page);
  await push(page, `${mine}?besuch=49`);
  await expect(keptOf(page).getByText(TASK)).toBeVisible();
  again.release();
  await expect(keptOf(page)).toHaveCount(0);
});
