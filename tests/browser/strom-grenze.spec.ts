import { baseUrl } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

test("stays usable without a stream of its own and catches up once one is free", async ({
  page,
  context,
  member,
}) => {
  await member.signIn();
  const cookies = await context.cookies(baseUrl);
  const elsewhere = new AbortController();
  try {
    // As many as an account may have by default. Its body tells that a stream is counted.
    await Promise.all(
      Array.from({ length: 30 }, async () => {
        const response = await fetch(
          `${baseUrl}/api/v1/workspaces/${member.workspace.id}/changes/stream`,
          {
            headers: {
              Cookie: cookies
                .map(({ name, value }) => `${name}=${value}`)
                .join("; "),
            },
            signal: elsewhere.signal,
          },
        );
        const { value } = await response.body!.getReader().read();
        expect(new TextDecoder().decode(value)).toContain("event: cursor");
      }),
    );

    const first = `Erste ${member.workspace.name}`;
    member.addTask(first);
    await page.goto(member.project.path);
    const outdated = page.getByText("Keine Verbindung. Stand eventuell");
    await expect(outdated).toBeVisible();
    const link = page.getByRole("link", { name: first });
    await hydrated(link);
    await link.click();
    const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    const second = `Zweite ${member.workspace.name}`;
    member.addTask(second);
    elsewhere.abort();
    await expect(page.getByRole("link", { name: second })).toBeVisible({
      timeout: 40_000,
    });
    await expect(outdated).toBeHidden();
  } finally {
    elsewhere.abort();
  }
});
