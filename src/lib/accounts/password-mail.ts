import { readAuthEnv } from "@/lib/auth/config";
import { FORGOT_PASSWORD_PATH } from "@/lib/auth/routes";
import { query, withTransaction } from "@/lib/db";
import { enqueueAfterChange } from "@/lib/jobs";
import { sendMail, type Mail } from "@/lib/mail";
import { attemptKey, HOUR } from "@/lib/rate-limit/attempts";
import { consumeLimits, secondsUntil } from "@/lib/rate-limit/counting";

/** Added by the database together with the new password, one at a time per account. */
export const PASSWORD_MAIL_JOB = "accounts.password-mail";
export const PASSWORD_MAILS = 5;

export const passwordMailKey = (accountId: string) =>
  attemptKey("password-mail", accountId);

const mailText = (
  forgotten: string,
  tokensRevoked: boolean,
): Omit<Mail, "to"> => ({
  subject: "Qatlas One: Dein Passwort wurde geändert",
  text:
    "Das Passwort deines Qatlas-One-Kontos wurde geändert. " +
    `${tokensRevoked ? "Dabei wurden alle API-Tokens widerrufen." : "Deine API-Tokens gelten weiter."}\n\n` +
    "Warst du das nicht, lege sofort ein neues Passwort fest und wähle dabei „Auch alle Tokens widerrufen“:\n\n" +
    forgotten,
});

/**
 * Tells the person about a changed password. Beyond the limit the mail waits, and one then stands for all
 * changes until it goes out. A failure is tried again as a job.
 */
export async function mailChangedPassword(
  payload: unknown,
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<void> {
  const { accountId, tokensRevoked = false } = payload as {
    accountId: string;
    tokensRevoked?: boolean;
  };
  const { rows } = await query<{ email: string }>(
    "SELECT email FROM auth_user WHERE id = $1 AND deleted_at IS NULL",
    [accountId],
  );
  const person = rows[0];
  if (!person) return;
  const limit = {
    key: passwordMailKey(accountId),
    capacity: PASSWORD_MAILS,
    windowSeconds: HOUR,
  };
  const { allowed, available } = await consumeLimits([{ ...limit, cost: 1 }]);
  if (!allowed) {
    const wait = `${Math.ceil(secondsUntil(limit, available[0]!, 1))} seconds`;
    return withTransaction((client) =>
      enqueueAfterChange(client, PASSWORD_MAIL_JOB, accountId, payload, {
        after: wait,
        latest: wait,
      }),
    );
  }
  try {
    const { publicUrl } = readAuthEnv();
    await deliver({
      to: person.email,
      ...mailText(new URL(FORGOT_PASSWORD_PATH, publicUrl).href, tokensRevoked),
    });
  } catch (error) {
    await consumeLimits([{ ...limit, cost: -1 }]);
    throw error;
  }
}
