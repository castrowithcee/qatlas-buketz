import type { Page } from "@playwright/test";
import { chatOfWorkspace, generalChannel, PHONE, test } from "./chat";
import { expect, goTo, hydrated } from "./fixtures";

test.use(PHONE);

const bar = (page: Page) => page.getByRole("list", { name: "Menüleiste" });

test("keeps Boards in the place of Bases, also after signing in again", async ({
  page,
  member,
}) => {
  await member.signIn();
  await page.goto(member.project.path);
  const more = bar(page).getByRole("button", { name: /^Mehr/ });
  await hydrated(more);
  await more.tap();
  await page
    .getByRole("dialog", { name: "Mehr" })
    .getByRole("button", { name: "Leiste anpassen" })
    .tap();
  const setup = page.getByRole("dialog", { name: "Leiste anpassen" });
  const inBar = (name: string) =>
    setup.getByRole("switch", { name: `${name} in der Leiste` });
  // Five are in, so a sixth cannot come.
  await expect(inBar("Boards")).toHaveAttribute("aria-disabled", "true");
  await inBar("Bases").tap();
  await inBar("Boards").tap();
  const forward = setup.getByRole("button", { name: "Boards nach vorn" });
  // Changes are sent one after the other, and leaving the page drops those that still wait.
  const kept = page.waitForEvent("requestfinished", (request) =>
    Boolean(request.postData()?.includes('"boards","chat"')),
  );
  await forward.tap();
  await expect(setup.getByRole("status")).toHaveText(
    "Boards steht an Stelle 4 von 5.",
  );
  const chosen = ["Aufgaben", "Projekte", "Wissen", "Boards", "Chat", "Mehr"];
  const names = () => bar(page).getByRole("listitem");
  await setup.getByRole("button", { name: "Fertig" }).tap();
  await expect(names()).toContainText(chosen);
  await kept;

  // The setting of the account shows the same.
  // An open page that loses its session leaves for the sign-in and would abort the next navigation.
  await goTo(page, "about:blank");
  await page.context().clearCookies();
  await member.signIn();
  await page.goto("/konto/darstellung");
  await expect(names()).toContainText(chosen);
  await expect(
    page.getByRole("switch", { name: "Bases in der Leiste" }),
  ).toHaveAttribute("aria-checked", "false");
});

for (const width of [360, 390]) {
  test(`hides nothing behind the bar at ${width} px`, async ({
    page,
    member,
  }) => {
    for (let task = 1; task <= 25; task++) {
      member.addTask(`Aufgabe ${task}`, { own: true });
    }
    await page.setViewportSize({ width, height: 700 });
    await member.signIn();
    const workspace = `/workspaces/${member.workspace.id}`;
    for (const path of [
      member.project.path,
      `${workspace}/aufgaben`,
      `${workspace}/projekte`,
      `${workspace}/wissen`,
      `${workspace}/bases`,
      `${workspace}/boards`,
      `${workspace}/dateien`,
      chatOfWorkspace(member.workspace.id),
      "/suche",
      "/hinweise",
      "/konto/darstellung",
    ]) {
      await page.goto(path);
      await expect(bar(page)).toBeVisible();
      // At the end of the page all of it lies above the bar.
      await expect
        .poll(
          () =>
            page.evaluate(() => {
              window.scrollTo(0, document.documentElement.scrollHeight);
              const end = [...document.querySelectorAll("#inhalt main")]
                .at(-1)!
                .getBoundingClientRect().bottom;
              const top = document
                .querySelector('[aria-label="Menüleiste"]')!
                .getBoundingClientRect().top;
              return end - top;
            }),
          { message: path },
        )
        .toBeLessThanOrEqual(0);
    }
  });
}

test("has no bar in a conversation, and a way back from it", async ({
  page,
  member,
}) => {
  const general = generalChannel(member.workspace.id);
  await member.signIn();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  const back = page.getByRole("link", { name: "Zurück zu den Channels" });
  await expect(back).toBeVisible();
  await expect(bar(page)).toBeHidden();
  await hydrated(back);
  await back.tap();
  await expect(bar(page)).toBeVisible();
});
