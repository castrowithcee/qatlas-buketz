import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { baseUrl, filesScanned } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

/** A PDF of one page that would raise an alert, if anything ran it. */
function pdfWithScript(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 4 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>",
    "<< /S /JavaScript /JS (app.alert\\(1\\)) >>",
  ];
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const at = text.length;
    text += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return String(at).padStart(10, "0");
  });
  const table = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${at} 00000 n \n`).join("")}`;
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  return Buffer.from(text, "latin1");
}

async function post(page: Page, path: string, data: Buffer | object) {
  const response = await page.request.post(`/api/v1/${path}`, {
    headers: {
      Origin: baseUrl,
      "Idempotency-Key": randomUUID(),
      ...(Buffer.isBuffer(data) && {
        "Content-Type": "application/octet-stream",
      }),
    },
    data,
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as { id: string };
}

test("opens a file in its project and closes back into the folder", async ({
  page,
  member,
}) => {
  await member.signIn();
  const project = `projects/${member.project.id}`;
  const folder = await post(page, `${project}/file-folders`, {
    name: "Ablage",
  });
  const icon = await (await page.request.get("/icon/512")).body();
  for (const [name, data] of [
    ["bild.png", icon],
    ["seite.html", Buffer.from("<script>alert(1)</script>")],
    ["logo.svg", Buffer.from('<svg onload="alert(1)"/>')],
    ["skript.pdf", pdfWithScript()],
  ] as const) {
    await post(page, `${project}/files?name=${name}&folder=${folder.id}`, data);
  }
  await filesScanned(member.workspace.id);
  const dialogs: string[] = [];
  page.on("dialog", (dialog) => {
    dialogs.push(dialog.message());
    void dialog.dismiss();
  });

  const inside = `${member.project.path}/dateien/ordner/${folder.id}`;
  await page.goto(inside);
  const open = async (name: string) => {
    await page
      .getByRole("table", { name: "Dateien und Ordner" })
      .getByRole("link", { name })
      .click();
    await expect(
      page.getByRole("heading", { name, exact: true }),
    ).toBeVisible();
  };
  const close = async () => {
    await page.getByRole("link", { name: "Schließen" }).click();
    await expect(page).toHaveURL(new RegExp(`${inside}$`));
  };

  await open("bild.png");
  await expect(
    page
      .getByRole("navigation", { name: "Projektbereiche" })
      .getByRole("link", { name: "Dateien" }),
  ).toHaveAttribute("aria-current", "true");
  const picture = page.getByRole("group", { name: /^Bild „bild\.png“/ });
  await hydrated(picture.getByRole("button", { name: "Vergrößern" }));
  // Without its picture the box is empty and leaves no room to move.
  await expect
    .poll(() =>
      picture
        .getByRole("img")
        .evaluate((node: HTMLImageElement) => node.naturalWidth),
    )
    .toBe(512);
  await picture.focus();
  await page.keyboard.press("+");
  await expect(
    picture.getByRole("button", { name: "Ganze Größe, jetzt 150 %" }),
  ).toBeVisible();
  await page.keyboard.press("ArrowRight");
  await expect(picture.getByRole("img")).toHaveAttribute(
    "style",
    /translate\(-48px/,
  );
  await page.keyboard.press("0");
  await expect(
    picture.getByRole("button", { name: "Ganze Größe, jetzt 100 %" }),
  ).toBeVisible();
  await close();

  for (const [name, source] of [
    ["seite.html", "<script>alert(1)</script>"],
    ["logo.svg", '<svg onload="alert(1)"/>'],
  ] as const) {
    await open(name);
    if (name === "seite.html") {
      const tab = page.getByRole("tab", { name: "Quelltext" });
      await hydrated(tab);
      await tab.click();
    }
    await expect(
      page.getByRole("region", { name: `Inhalt von „${name}“` }),
    ).toHaveText(source);
    await close();
  }

  await open("skript.pdf");
  await expect(
    page.getByRole("img", { name: "Seite 1 von 1 aus „skript.pdf“" }),
  ).toBeVisible();
  expect(dialogs).toEqual([]);
});
