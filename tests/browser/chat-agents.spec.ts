import { randomBytes, randomUUID } from "node:crypto";
import type { APIRequestContext } from "@playwright/test";
import { createApiTokenValue } from "../../src/lib/tokens/token";
import {
  chatOfWorkspace,
  field,
  generalChannel,
  log,
  PHONE,
  test,
} from "./chat";
import { expect, hydrated, sql } from "./fixtures";

/** An agent of the account with a token that reads and writes in the chat. */
function agentOf(userId: string, workspaceId: string) {
  const id = randomUUID();
  const name = `Bote${randomBytes(3).toString("hex")}`;
  const token = createApiTokenValue();
  sql(`INSERT INTO app.agent (id, user_id, name) VALUES ('${id}', '${userId}', '${name}');
INSERT INTO app.api_token (id, user_id, agent_id, name, token_hash, prefix, workspace_ids, project_ids, chat_level)
  VALUES ('${randomUUID()}', '${userId}', '${id}', '${name}', '${token.hash}', '${token.displayPrefix}', '{${workspaceId}}', '{}', 'write');`);
  return { id, name, token: token.token };
}

async function answer(
  request: APIRequestContext,
  token: string,
  channel: string,
  body: string,
) {
  const response = await request.post(`/api/v1/${channel}/messages`, {
    headers: {
      Authorization: `Bearer ${token}`,
      "Idempotency-Key": randomUUID(),
    },
    data: { id: randomUUID(), body },
  });
  expect(response.status(), await response.text()).toBe(201);
}

test("a person mentions their agent, whose answer shows that it runs", async ({
  page,
  member,
  playwright,
  elsewhere,
}) => {
  const agent = agentOf(member.userId, member.workspace.id);
  // Without the cookie of the person.
  const api = await playwright.request.newContext({
    baseURL: test.info().project.use.baseURL,
  });
  const channels = `workspaces/${member.workspace.id}/chat-channels`;
  await member.signIn();
  await page.goto(
    `${chatOfWorkspace(member.workspace.id)}/${generalChannel(member.workspace.id)}`,
  );
  await hydrated(field(page));

  await field(page).pressSequentially(`@${agent.name.slice(0, 5)}`);
  const option = page.getByRole("option", { name: new RegExp(agent.name) });
  await expect(option).toContainText("Agent · läuft gerade nicht");
  await option.click();
  await expect(field(page)).toHaveValue(`@${agent.name} `);
  await expect(
    page.getByText(
      `${agent.name} läuft gerade nicht und liest das beim nächsten Start.`,
    ),
  ).toBeVisible();
  await page.keyboard.type("prüf bitte die Texte");
  await page.keyboard.press("Enter");
  await expect(log(page)).toContainText(`@${agent.name}`);

  await answer(
    api,
    agent.token,
    `${channels}/${generalChannel(member.workspace.id)}`,
    "Mache ich",
  );
  const reply = log(page).getByRole("article").filter({ hasText: "Mache ich" });
  await expect(reply).toContainText(`Agent ‚${agent.name}‘ für Browser`);
  await expect(reply.getByText(", läuft", { exact: true })).toBeAttached();

  await page.getByRole("button", { name: "Agent anschreiben" }).click();
  await page.getByRole("combobox", { name: "Agent suchen" }).fill(agent.name);
  await page.getByRole("option", { name: new RegExp(agent.name) }).click();
  const conversation = page.getByRole("textbox", {
    name: `Nachricht an ${agent.name}`,
  });
  await expect(conversation).toBeVisible();
  await expect(
    page.getByText(`${agent.name} läuft gerade und antwortet`),
  ).toBeVisible();
  const channelId = new URL(page.url()).pathname.split("/").at(-1)!;
  await hydrated(conversation);
  await conversation.fill("Nur wir beide");
  // Shown before it is there, and only with it does the agent know of the conversation.
  const sent = page.waitForResponse(
    (response) =>
      response.request().method() === "POST" &&
      response.url().endsWith(`/${channelId}/messages`),
  );
  await page.keyboard.press("Enter");
  await expect(log(page)).toContainText("Nur wir beide");
  expect((await sent).status()).toBe(201);
  await answer(api, agent.token, `${channels}/${channelId}`, "Verstanden");
  await expect(log(page)).toContainText("Verstanden");
  const listed = page.getByRole("list", { name: "Agents" }).getByRole("link", {
    name: new RegExp(`^${agent.name} ?, läuft(?! gerade)`),
  });
  await expect(listed).toBeVisible();

  const phone = await elsewhere({
    ...PHONE,
    storageState: await page.context().storageState(),
  });
  const small = await phone.newPage();
  await small.goto(chatOfWorkspace(member.workspace.id));
  await small
    .getByRole("list", { name: "Agents" })
    .getByRole("link", { name: new RegExp(`^${agent.name}`) })
    .tap();
  await expect(log(small)).toContainText("Verstanden");
  await expect(small.getByRole("heading", { level: 1 })).toHaveText(agent.name);
  await api.dispose();
});
