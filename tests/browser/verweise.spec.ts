import { randomUUID } from "node:crypto";
import { baseUrl, psql } from "../integration/stack";
import { expect, goTo, test } from "./fixtures";
import { saveMark } from "./save-mark";

test("names a task on a page, which the task then shows", async ({
  page,
  member,
}) => {
  const title = `Verweisziel ${member.workspace.name}`;
  const task = member.addTask(title);
  await member.signIn();
  const type = psql(
    "postgres",
    `SELECT id FROM app.page_type WHERE workspace_id = '${member.workspace.id}' AND active LIMIT 1`,
  );
  const response = await page.request.post(
    `/api/v1/projects/${member.project.id}/pages`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { title: "Verweise", type, content: "Anfang." },
    },
  );
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  await page.goto(`${member.project.path}/dokumentation/${id}`);

  const field = page.getByRole("textbox", { name: "Inhalt der Seite" });
  await field.getByText("Anfang.").click();
  await page.keyboard.press("End");
  await page.keyboard.type(" [[Verweisziel");
  await expect(page.getByRole("option", { name: title })).toBeVisible();
  await page.keyboard.press("Enter");
  const chip = field.locator("[data-kind=task]");
  await expect(chip).toContainText(title);
  await expect(chip).toContainText("Offen");
  await expect(saveMark(page)).toBeAttached();

  await goTo(page, task);
  const links = page.locator("[data-links=task]");
  await expect(
    links.getByRole("link", { name: "Verweise", exact: true }),
  ).toBeVisible();
  await expect(links).toContainText("im Text genannt");
});
