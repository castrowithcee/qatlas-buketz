import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import {
  chatOfWorkspace,
  field,
  generalChannel,
  log,
  PHONE,
  test,
} from "./chat";
import { choosePlace, expect, goTo, hydrated, sql } from "./fixtures";

/** A picture of one black pixel. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const NOTE = {
  name: "Preisliste.txt",
  mimeType: "text/plain",
  buffer: Buffer.from("Riesling 9 Euro"),
};

const attached = (page: Page) => page.getByRole("list", { name: "Angehängt" });
const picture = (page: Page) =>
  log(page).getByRole("button", { name: "Bild öffnen: „punkt.png“" });
const widthOf = (page: Page, within: string) =>
  page
    .locator(within)
    .evaluate((image: HTMLImageElement) => image.naturalWidth);

/** Pastes a picture into the field, as after a screenshot. */
const paste = (page: Page) =>
  field(page).evaluate((node, content) => {
    const data = new DataTransfer();
    const bytes = Uint8Array.from(atob(content), (one) => one.charCodeAt(0));
    data.items.add(new File([bytes], "punkt.png", { type: "image/png" }));
    node.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      }),
    );
  }, PNG);

test("sends a pasted picture and a chosen file, which somebody else opens and keeps", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  const channel = `${chatOfWorkspace(member.workspace.id)}/${generalChannel(member.workspace.id)}`;
  await member.signIn();
  await page.goto(channel);
  const second = await elsewhere();
  await colleague.signIn(second);
  const theirs = await second.newPage();
  await theirs.goto(channel);
  await hydrated(field(theirs));

  await hydrated(field(page));
  await paste(page);
  await expect(attached(page)).toContainText("punkt.png");
  await page.getByLabel("Dateien zum Anhängen").setInputFiles(NOTE);
  await expect(attached(page)).toContainText("Preisliste.txt");
  await field(page).fill("Die neuen Preise");
  // They may still be on their way.
  await field(page).press("Enter");
  await expect(attached(page)).toHaveCount(0);

  await expect(log(theirs).getByText("Die neuen Preise")).toBeVisible();
  await filesScanned(member.workspace.id);
  await expect(picture(theirs)).toBeVisible();
  await expect
    .poll(() => widthOf(theirs, '[data-chat-log] img[alt="punkt.png"]'))
    .toBe(1);
  await picture(theirs).click();
  const viewer = theirs.getByRole("dialog", { name: "punkt.png" });
  await expect
    .poll(() => widthOf(theirs, 'dialog[open] img[alt="punkt.png"]'))
    .toBe(1);
  await viewer.press("Escape");
  await expect(viewer).toHaveCount(0);

  await log(theirs)
    .getByRole("button", { name: /^Datei öffnen: Preisliste\.txt/ })
    .click();
  const file = theirs.getByRole("dialog", { name: "Preisliste.txt" });
  const address = await file
    .getByRole("link", { name: "Herunterladen" })
    .getAttribute("href");
  expect(await (await theirs.request.get(address!)).text()).toBe(
    NOTE.buffer.toString(),
  );
  await file.getByRole("button", { name: "In Dateien ablegen" }).click();
  const sheet = theirs.getByRole("dialog", {
    name: "„Preisliste.txt“ in Dateien ablegen",
  });
  await choosePlace(sheet, "Ort", member.project.name);
  await sheet.getByRole("button", { name: "Ablegen", exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await theirs.getByRole("link", { name: "Datei öffnen" }).click();
  await expect(theirs).toHaveURL(
    new RegExp(`${member.project.path}/dateien/[0-9a-f-]{36}$`),
  );
  await expect(
    theirs.getByRole("heading", { name: "Preisliste.txt", exact: true }),
  ).toBeVisible();
});

test("shows a file of a private channel to nobody else", async ({
  page,
  member,
  colleague,
  elsewhere,
}) => {
  await member.signIn();
  const channels = `/api/v1/workspaces/${member.workspace.id}/chat-channels`;
  const response = await page.request.post(channels, {
    headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
    data: { name: "Vertraulich", kind: "private" },
  });
  expect(response.status(), await response.text()).toBe(201);
  const { id } = (await response.json()) as { id: string };
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${id}`);
  await hydrated(field(page));
  await paste(page);
  await expect(attached(page)).toContainText("punkt.png");
  await field(page).press("Enter");
  await filesScanned(member.workspace.id);
  await expect(picture(page)).toBeVisible();
  const source = await picture(page).locator("img").getAttribute("src");
  const file = /files\/([0-9a-f-]{36})\//.exec(source!)![1]!;

  const second = await elsewhere();
  await colleague.signIn(second);
  const content = `/api/v1/files/${file}/content`;
  for (const address of [
    content,
    `${content}?disposition=inline`,
    `${content}?disposition=inline&purpose=thumbnail`,
    `/api/v1/files/${file}`,
    `/api/html-sources/${file}`,
  ]) {
    const answer = await second.request.get(address);
    expect(answer.status(), address).toBe(404);
  }
  expect((await page.request.get(content)).status()).toBe(200);
});

test("attaches a file with a finger and takes it out again", async ({
  member,
  colleague,
  elsewhere,
}) => {
  const phone = await elsewhere(PHONE);
  const general = generalChannel(member.workspace.id);
  await colleague.signIn(phone);
  const page = await phone.newPage();
  await page.goto(`${chatOfWorkspace(member.workspace.id)}/${general}`);
  await hydrated(field(page));
  await page.getByRole("button", { name: "Anhängen oder verlinken" }).tap();
  const chooser = page.waitForEvent("filechooser");
  await page
    .getByRole("dialog", { name: "Anhängen oder verlinken" })
    .getByRole("option", { name: "Datei anhängen" })
    .tap();
  const image = {
    name: "punkt.png",
    mimeType: "image/png",
    buffer: Buffer.from(PNG, "base64"),
  };
  await (await chooser).setFiles([image, NOTE]);
  await expect(attached(page).getByRole("listitem")).toHaveCount(2);
  await attached(page)
    .getByRole("button", { name: /: „Preisliste\.txt“$/ })
    .tap();
  await expect(attached(page).getByRole("listitem")).toHaveCount(1);
  await page.getByRole("button", { name: "Senden" }).tap();
  await filesScanned(member.workspace.id);
  await picture(page).tap();
  await expect(page.getByRole("dialog", { name: "punkt.png" })).toBeVisible();
  // Nothing may push the page wider than the window.
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("keeps a file of the channel of a project in the folder of the project", async ({
  page,
  member,
}) => {
  const { id, path } = member.project;
  sql(
    `UPDATE app.project_member SET role_id = (SELECT id FROM app.role WHERE workspace_id IS NULL AND key = 'project_manager') WHERE project_id = '${id}' AND user_id = '${member.userId}';`,
  );
  await member.signIn();
  const response = await page.request.put(
    `/api/v1/projects/${id}/chat-channel`,
    {
      headers: { Origin: baseUrl, "Idempotency-Key": randomUUID() },
      data: { enabled: true },
    },
  );
  expect(response.status(), await response.text()).toBe(200);
  await page.goto(`${path}/chat`);
  await hydrated(field(page));
  await page.getByLabel("Dateien zum Anhängen").setInputFiles(NOTE);
  await expect(attached(page)).toContainText("Preisliste.txt");
  await field(page).press("Enter");
  await expect(attached(page)).toHaveCount(0);
  await filesScanned(member.workspace.id);
  await expect(
    log(page).getByRole("button", { name: /^Datei öffnen: Preisliste\.txt/ }),
  ).toBeVisible();

  await goTo(page, `${path}/dateien`);
  await page.getByRole("link", { name: "Chat", exact: true }).last().click();
  await expect(
    page.getByRole("link", { name: "Preisliste.txt" }),
  ).toBeVisible();
});
