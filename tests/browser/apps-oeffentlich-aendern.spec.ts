import {
  addTasting,
  AT_MAIL,
  BY_HAND,
  formOf,
  openAccess,
  overflow,
  stranger,
} from "./apps";
import { expect, goTo, hydrated, test } from "./fixtures";

for (const width of [1280, 375]) {
  test(`lets whoever registered change that over a link at a width of ${width}`, async ({
    browser,
    page,
    member,
  }) => {
    await page.setViewportSize({ width, height: 760 });
    await member.signIn();
    const tasting = await addTasting(page, member);
    const access = await openAccess(page, member, tasting.base, "Weinprobe");
    const allowed = access.sheet.getByRole("checkbox", {
      name: /^Wer etwas absendet/,
    });
    const days = access.sheet.getByRole("spinbutton", {
      name: "Frist in Tagen",
    });
    await expect(allowed).not.toBeChecked();
    await expect(days).toHaveCount(0);
    await allowed.focus();
    await page.keyboard.press("Space");
    await expect(allowed).toBeChecked();
    await expect(days).toHaveValue("14");
    expect(await overflow(page)).toBeLessThanOrEqual(0);

    let link: string;
    const first = await stranger(browser, width);
    try {
      const theirs = await first.newPage();
      await goTo(theirs, tasting.path);
      const { form, submit, name, count, mail, choose } = formOf(theirs);
      await hydrated(submit);
      await name.fill("Clara Henning");
      await choose("Riesling im Vergleich");
      await count.fill("2");
      await mail.fill(`clara${AT_MAIL}`);
      await submit.click();
      await expect(
        form.getByRole("button", { name: "Link kopieren" }),
      ).toBeFocused();
      link = (await form.getByTestId("edit-link").textContent())!;
      expect(link).toContain("#angaben=");
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
    } finally {
      await first.close();
    }

    // On another device, days later.
    const second = await stranger(browser, width);
    try {
      const theirs = await second.newPage();
      const secret = link.split(".").pop()!;
      const asked: string[] = [];
      theirs.on("request", (request) => {
        const { referer = "" } = request.headers();
        // The part behind the # never leaves the browser.
        asked.push(request.url().split("#")[0]!, referer);
      });
      await goTo(theirs, link);
      const { form, save, change, name, count, mail } = formOf(theirs);
      await expect(save).toBeVisible();
      await expect(theirs).not.toHaveURL(/#/);
      await expect(theirs).not.toHaveTitle(new RegExp(secret));
      await expect(name).toHaveValue("Clara Henning");
      await expect(form).toContainText("Riesling im Vergleich");
      await expect(count).toHaveValue("2");
      await expect(mail).toHaveValue(`clara${AT_MAIL}`);
      expect(await overflow(theirs)).toBeLessThanOrEqual(0);
      await count.fill("5");
      await theirs.keyboard.press("Enter");
      await expect(
        form.getByText("Deine Änderungen sind gespeichert.").last(),
      ).toBeVisible();
      expect(await tasting.registered()).toEqual({
        [BY_HAND]: { count: 4 },
        "Clara Henning": { count: 5, mail: `clara${AT_MAIL}` },
      });

      await change.click();
      await expect(count).toHaveValue("5");
      await count.fill("6");
      await form.getByRole("button", { name: "Abbrechen" }).click();
      await expect(
        form.getByText("Es wurde nichts geändert.").last(),
      ).toBeVisible();
      expect(asked.filter((text) => text.includes(secret))).toEqual([]);
      expect(await second.cookies()).toEqual([]);

      // Once only invited people come in, the link ends as well. It stays so when the app is public again.
      await access.radio(/^Nur Eingeladene/).click();
      await page
        .getByRole("dialog", { name: "Nur noch Eingeladene?", exact: true })
        .getByRole("button", { name: "Zurückstellen" })
        .click();
      await expect(allowed).toHaveCount(0);
      await change.click();
      await expect(theirs.getByText(/^Dieser Link gilt nicht/)).toBeVisible();
      expect((await tasting.registered())["Clara Henning"]).toMatchObject({
        count: 5,
      });
    } finally {
      await second.close();
    }
  });
}

test("shows the empty form when a link opens nothing", async ({
  browser,
  page,
  member,
}) => {
  await member.signIn();
  const tasting = await addTasting(page, member);
  const context = await stranger(browser, 375);
  try {
    const theirs = await context.newPage();
    await goTo(theirs, `${tasting.path}#angaben=unbekannt.x`);
    const { submit, name } = formOf(theirs);
    await expect(
      theirs.getByText(/^Dieser Link gilt nicht oder nicht mehr/),
    ).toBeVisible();
    await expect(theirs).not.toHaveURL(/#/);
    await hydrated(submit);
    await expect(name).toHaveValue("");
  } finally {
    await context.close();
  }
});
