import { randomBytes } from "node:crypto";
import { addDays } from "@/lib/tasks/calendar-days";
import { expect, hydrated, test } from "./fixtures";

// A calendar of others, fetched by the worker from the web server of compose.ci.yaml.
const siteUrl = `http://127.0.0.1:${process.env.CI_SITE_PORT ?? "8091"}`;

for (const width of [375, 1280]) {
  test(`shows a calendar of others, striped on its day, at ${width}px`, async ({
    page,
    member,
  }) => {
    const run = randomBytes(6).toString("hex");
    const day = new Date().toISOString().slice(0, 10);
    const compact = (value: string) => value.replaceAll("-", "");
    const title = `Vereinsfest ${run}`;
    await fetch(`${siteUrl}/_put?path=/${run}.ics&status=200`, {
      method: "POST",
      body: [
        "BEGIN:VCALENDAR",
        "BEGIN:VEVENT",
        `UID:${run}`,
        `SUMMARY:${title}`,
        `DTSTART;VALUE=DATE:${compact(day)}`,
        `DTEND;VALUE=DATE:${compact(addDays(day, 1))}`,
        "END:VEVENT",
        "END:VCALENDAR",
        "",
      ].join("\r\n"),
    });
    await page.setViewportSize({ width, height: 800 });
    await member.signIn();
    await page.goto("/konto/kalender");
    const add = page.getByRole("button", { name: "Hinzufügen" });
    await hydrated(add);
    await page
      .getByLabel("Adresse des Kalenders, endet meist auf .ics")
      .fill(`https://linkvorschau-site/${run}.ics?key=${run}`);
    await add.click();
    const list = page.getByRole("list", { name: "Andere Kalender" });
    await expect(list).toContainText("linkvorschau-site");
    await expect(list).toContainText("Zuletzt abgeglichen", {
      timeout: 60_000,
    });
    expect(await page.content()).not.toContain(`key=${run}`);

    await page.goto(`${member.project.path}?darstellung=kalender&tag=${day}`);
    const date = page
      .getByRole("button", { name: new RegExp(`^${title}, ganztägig`) })
      .filter({ visible: true });
    await expect(date).toBeVisible({ timeout: 45_000 });
    await expect(date).toHaveClass(/extk/);
    if (width === 1280) {
      await expect(
        page.locator(`li[data-day="${day}"]`).getByRole("button", {
          name: new RegExp(title),
        }),
      ).toBeVisible();
    }
    const toggle = page.getByRole("switch", { name: "Andere Kalender" });
    await toggle.click();
    await expect(date).toHaveCount(0);
    await expect(toggle).toHaveAttribute("aria-checked", "false");
  });
}
