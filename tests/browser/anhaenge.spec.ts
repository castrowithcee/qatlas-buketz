import { expect, hydrated, test } from "./fixtures";

/** A PDF of two pages with a black square on each. */
function pdf(): Buffer {
  const drawing = "20 20 160 160 re f";
  const page =
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 5 0 R >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    page,
    page,
    `<< /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`,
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

test("attaches a PDF and previews it from this instance alone", async ({
  page,
  member,
  baseURL,
}) => {
  await member.signIn();
  const title = `Anhang ${member.workspace.name}`;
  member.addTask(title);
  const foreign: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (/^https?:/.test(url) && new URL(url).origin !== baseURL) {
      foreign.push(url);
    }
  });

  await page.goto(member.project.path);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  await expect(
    sheet.getByRole("button", { name: "Hinzufügen", exact: true }),
  ).toBeVisible();
  await sheet.getByLabel("Dateien zum Hochladen").setInputFiles({
    name: "plan.pdf",
    mimeType: "application/pdf",
    buffer: pdf(),
  });
  await sheet.getByRole("button", { name: "Vorschau: „plan.pdf“" }).click();

  const preview = page.getByRole("dialog", { name: "plan.pdf" });
  const canvas = preview.getByRole("img", {
    name: "Seite 1 von 2 aus „plan.pdf“",
  });
  // Drawn, not just there: the middle of the page is black.
  const middle = () =>
    canvas.evaluate((node: HTMLCanvasElement) => [
      ...node
        .getContext("2d")!
        .getImageData(node.width / 2, node.height / 2, 1, 1).data,
    ]);
  await expect.poll(middle).toEqual([0, 0, 0, 255]);
  await preview.getByRole("button", { name: "Nächste Seite" }).click();
  await expect(
    preview.getByRole("img", { name: "Seite 2 von 2 aus „plan.pdf“" }),
  ).toBeVisible();
  expect(foreign).toEqual([]);
});

test("shows an attached image and the app icon without the image optimizer", async ({
  page,
  member,
}) => {
  await member.signIn();
  const icon = await page.request.get("/icon/512");
  expect(icon.headers()["content-type"]).toBe("image/png");
  const optimized = await page.request.get(
    "/_next/image?url=%2Ficon%2F512&w=640&q=75",
  );
  expect(optimized.status()).toBe(404);

  const title = `Bild ${member.workspace.name}`;
  member.addTask(title);
  await page.goto(member.project.path);
  const link = page.getByRole("link", { name: title });
  await hydrated(link);
  await link.click();
  const sheet = page.getByRole("dialog", { name: "Aufgabe", exact: true });
  await expect(
    sheet.getByRole("button", { name: "Hinzufügen", exact: true }),
  ).toBeVisible();
  await sheet.getByLabel("Dateien zum Hochladen").setInputFiles({
    name: "symbol.png",
    mimeType: "image/png",
    buffer: await icon.body(),
  });
  await sheet.getByRole("button", { name: "Vorschau: „symbol.png“" }).click();
  const image = page
    .getByRole("dialog", { name: "symbol.png" })
    .getByRole("img", { name: "symbol.png" });
  await expect
    .poll(() => image.evaluate((node: HTMLImageElement) => node.naturalWidth))
    .toBe(512);
});
