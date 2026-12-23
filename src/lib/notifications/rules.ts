/** How a mention is written. Without server code, so client components can use it too. */

/**
 * A mention is an inline link in Markdown, readable everywhere: [@Name](buketz:account/<id>). Only the
 * id counts. The name is whatever the author wrote, so every view takes it from the account instead.
 */
export const MENTION_PREFIX = "buketz:account/";
/** As in app.notify_mentions. */
export const MAX_MENTIONS = 50;
/** As in the policies of app.notification. */
export const NOTIFICATION_DAYS = 90;
/** Where counting stops: more unread notifications than this are reported as this many. */
export const MAX_UNREAD_COUNT = 100;
export const PERSON_NAME_MAX_LENGTH = 200;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The id of the account that the address of a link mentions, null for any other address. */
export function mentionedAccount(url: string): string | null {
  if (!url.startsWith(MENTION_PREFIX)) return null;
  const id = url.slice(MENTION_PREFIX.length);
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** The mention of an account as Markdown. */
export function mentionMarkdown(person: { id: string; name: string }): string {
  const name = person.name
    .replace(/\s+/g, " ")
    .replace(/[\\`*_[\]<>&~!|:]/g, "\\$&");
  return `[@${name}](${MENTION_PREFIX}${person.id})`;
}
