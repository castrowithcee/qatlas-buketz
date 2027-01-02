import { isLocale } from "@/i18n/locales";
import type { Actor } from "@/lib/auth/actor";
import { withActingAccount } from "@/lib/db";

/** False for a value that is no language of the app. */
export async function setLanguage(
  actor: Actor,
  locale: unknown,
): Promise<boolean> {
  if (!isLocale(locale)) return false;
  await withActingAccount(actor, (client) =>
    client.query(
      `INSERT INTO account_language (account_id, locale) VALUES ($1, $2)
       ON CONFLICT (account_id) DO UPDATE SET locale = excluded.locale`,
      [actor.accountId, locale],
    ),
  );
  return true;
}
