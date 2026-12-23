import { createHash, randomBytes, randomInt } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import { psqlSession } from "../integration/stack";
import { expect, hydrated, test } from "./fixtures";

test("signs in through the form", async ({ page, member }) => {
  const password = randomBytes(18).toString("base64url");
  const hash = await hashPassword(password);
  expect(
    psqlSession(
      "postgres",
      `INSERT INTO app.auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES (gen_random_uuid(), '${member.userId}', 'credential', '${member.userId}', '${hash}', now());`,
    ),
  ).not.toContain("ERROR");
  // Sign-ins are limited per client address, and repeated runs share one stack: each run
  // comes from its own address.
  const ip = `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;
  await page.setExtraHTTPHeaders({ "x-forwarded-for": ip });

  await page.goto("/anmelden");
  const submit = page.getByRole("button", { name: "Anmelden" });
  await hydrated(submit);
  await page.getByLabel("E-Mail", { exact: true }).fill(member.email);
  await page.getByLabel("Passwort", { exact: true }).fill(password);
  await submit.click();

  await expect(
    page.getByRole("heading", { name: member.workspace.name }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: member.project.name }).first(),
  ).toBeVisible();

  const account = createHash("sha256").update(member.email).digest("hex");
  psqlSession(
    "postgres",
    `DELETE FROM app.rate_limit_counter WHERE key LIKE '%:${ip}%' OR key = 'sign-in-account:${account}';`,
  );
});
