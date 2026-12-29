import type {
  BrowserContext,
  BrowserContextOptions,
  Page,
} from "@playwright/test";
import { baseUrl, psql } from "../integration/stack";
import { sql, test as base } from "./fixtures";

/** A phone with a finger, for `test.use` and for a context of its own. */
export const PHONE = {
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
};

export const test = base.extend<{
  /** A further browser with a session of its own, closed again after the test. */
  elsewhere: (options?: BrowserContextOptions) => Promise<BrowserContext>;
}>({
  elsewhere: async ({ browser }, provide) => {
    const made: BrowserContext[] = [];
    await provide(async (options) => {
      const context = await browser.newContext({
        baseURL: baseUrl,
        ...options,
      });
      made.push(context);
      return context;
    });
    for (const context of made) await context.close();
  },
});

export const chatOfWorkspace = (workspaceId: string) =>
  `/workspaces/${workspaceId}/chat`;

/** The channel that everybody but the guests is in. */
export const generalChannel = (workspaceId: string) =>
  psql(
    "postgres",
    `SELECT id FROM app.chat_channel WHERE workspace_id = '${workspaceId}' AND is_general`,
  ).trim();

/** Writes a message as somebody else would, the open pages hear of it. */
export function say(accountId: string, channelId: string, body: string) {
  sql(`BEGIN;
SELECT set_config('buketz.acting_account', '${accountId}', true);
SELECT app.write_chat_message(gen_random_uuid(), '${channelId}', '${body}');
COMMIT;`);
}

export const field = (page: Page) =>
  page.getByRole("textbox", { name: /^Nachricht an/ });
export const log = (page: Page) =>
  page.getByRole("log", { name: /^Nachrichten in/ });
