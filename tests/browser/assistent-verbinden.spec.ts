import { createHash, randomBytes, randomInt } from "node:crypto";
import { hashPassword } from "better-auth/crypto";
import type { Page } from "@playwright/test";
import { baseUrl } from "../integration/stack";
import {
  expect,
  hydrated,
  ownerWithTotp,
  sql,
  test,
  type Member,
} from "./fixtures";

const CLIENT = "https://claude.ai/oauth/claude-code-client-metadata";
const CALLBACK = "http://localhost:49813/callback";

/**
 * Claude Code as if its document had been read just now: the stack cannot reach claude.ai (compose.ci.yaml), and Better
 * Auth then goes on with what it has stored. The row stays, so that runs beside each other do not take it from each other.
 */
function knowAssistant() {
  const resource = `${baseUrl}/mcp`;
  const list = (...items: string[]) => `'${JSON.stringify(items)}'`;
  sql(`INSERT INTO app.auth_oauth_client (client_id, client_discovery_id, name, uri, scopes, redirect_uris, token_endpoint_auth_method, application_type, grant_types, response_types, created_at, updated_at)
  VALUES ('${CLIENT}', 'cimd', 'Claude Code', 'https://claude.ai', ${list("mcp", "offline_access")}, ${list("http://localhost/callback", "http://127.0.0.1/callback")}, 'none', 'native', ${list("authorization_code", "refresh_token")}, ${list("code")}, now(), now())
  ON CONFLICT (client_id) DO UPDATE SET updated_at = now();
INSERT INTO app.auth_oauth_resource (identifier, name, created_at, updated_at)
  VALUES ('${resource}', '${resource}', now(), now()) ON CONFLICT (identifier) DO NOTHING;
INSERT INTO app.auth_oauth_client_resource (client_id, resource_id, created_at)
  VALUES ('${CLIENT}', '${resource}', now()) ON CONFLICT (client_id, resource_id) DO NOTHING;`);
}

/** What the assistant opens in the browser of the person. */
function signInAddress(state: string) {
  const challenge = createHash("sha256")
    .update(randomBytes(32).toString("base64url"))
    .digest("base64url");
  return `/api/auth/oauth2/authorize?${new URLSearchParams({
    client_id: CLIENT,
    redirect_uri: CALLBACK,
    response_type: "code",
    code_challenge: challenge,
    code_challenge_method: "S256",
    state,
  })}`;
}

async function withPassword(page: Page, { userId, email }: Member) {
  const password = randomBytes(18).toString("base64url");
  sql(
    `INSERT INTO app.auth_account (id, account_id, provider_id, user_id, password, updated_at) VALUES (gen_random_uuid(), '${userId}', 'credential', '${userId}', '${await hashPassword(password)}', now());`,
  );
  // Sign-ins are limited per client address, and repeated runs share one stack.
  await page.setExtraHTTPHeaders({
    "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
  });
  return { email, password };
}

const noOverflow = async (page: Page) =>
  expect(
    await page.evaluate(
      () =>
        document.documentElement.scrollWidth -
        document.documentElement.clientWidth,
    ),
  ).toBe(0);

for (const width of [320, 1280]) {
  test(`connects an assistant through sign-in and second factor, and ends it, at ${width} pixels`, async ({
    page,
    member,
  }) => {
    knowAssistant();
    const totp = await ownerWithTotp(member.userId, member.workspace.id);
    const { email, password } = await withPassword(page, member);
    await page.setViewportSize({ width, height: 800 });
    await page.route("http://localhost:49813/**", (route) =>
      route.fulfill({ contentType: "text/plain", body: "Assistent" }),
    );

    await page.goto(signInAddress("first"));
    await expect(page).toHaveURL(/\/anmelden\?.*sig=/);
    const submit = page.getByRole("button", { name: "Anmelden" });
    await hydrated(submit);
    await page.getByLabel("E-Mail", { exact: true }).fill(email);
    await page.getByLabel("Passwort", { exact: true }).fill(password);
    await submit.click();
    await page.getByLabel("Code aus der Authenticator-App").fill(totp.right());
    await page.getByRole("button", { name: "Bestätigen" }).click();

    await expect(page).toHaveURL(/\/verbinden\?.*sig=/);
    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Claude Code möchte mit Buketz arbeiten",
      }),
    ).toBeVisible();
    await expect(page.getByText("auf diesem Gerät")).toBeVisible();
    await expect(
      page.getByRole("checkbox", { name: member.workspace.name }),
    ).toBeChecked();
    await noOverflow(page);
    const allow = page.getByRole("button", { name: "Erlauben" });
    await hydrated(allow);
    await allow.click();
    await expect(page).toHaveURL(/localhost:49813\/callback\?.*code=/);
    expect(new URL(page.url()).searchParams.get("state")).toBe("first");

    await page.goto("/konto/tokens");
    const agent = page.getByRole("list", { name: "Agent Claude Code" });
    await expect(agent).toContainText(member.workspace.name);
    await noOverflow(page);
    const actions = agent.getByRole("button", {
      name: "Aktionen für die Verbindung mit Claude Code",
    });
    await hydrated(actions);
    await actions.click();
    await page.getByRole("menuitem", { name: "Verbindung trennen…" }).click();
    await page.getByRole("button", { name: "Trennen", exact: true }).click();
    await expect(
      page.getByRole("list", { name: "Getrennte Verbindungen" }),
    ).toContainText("Claude Code");

    await page.goto(signInAddress("second"));
    const deny = page.getByRole("button", { name: "Ablehnen" });
    await hydrated(deny);
    await deny.click();
    await expect(page).toHaveURL(/localhost:49813\/callback\?.*error=/);
    expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");
  });
}
