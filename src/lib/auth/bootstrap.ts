import { withTransaction } from "@/lib/db";
import { readAuthEnv } from "./config";
import { NEW_PASSWORD_PATH } from "./routes";
import type { Auth, PasswordMailText } from "./server";

export const welcomeMailText: PasswordMailText = (url) => ({
  subject: "Buketz: Zugang als Instanz-Admin",
  text:
    "Für dich wurde ein Buketz-Konto als Instanz-Admin angelegt. Über diesen Link legst du dein Passwort fest:\n\n" +
    `${url}\n\n` +
    "Der Link gilt eine Stunde und nur einmal. Nach der ersten Anmeldung richtest du die Zwei-Faktor-Anmeldung ein.",
});

export class BootstrapError extends Error {
  constructor(
    readonly reason: "invalid_email" | "admin_exists" | "account_exists",
  ) {
    super(reason);
    this.name = "BootstrapError";
  }
}

export type BootstrapResult = "created" | "resent";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * Creates the first instance admin without a password and sends a link to set one, so the
 * password never passes through a shell, and the mailbox is proven on the way. While that
 * admin has not set a password yet, a repeated call only sends a new link.
 */
export async function bootstrapInstanceAdmin(
  auth: Auth,
  input: { email: string; name: string },
): Promise<BootstrapResult> {
  const email = input.email.trim().toLowerCase();
  if (!EMAIL.test(email)) throw new BootstrapError("invalid_email");

  const result = await withTransaction(async (client) => {
    // Serializes concurrent runs so that "first admin" stays true.
    await client.query("LOCK TABLE instance_admin IN EXCLUSIVE MODE");
    const admins = await client.query<{
      email: string;
      has_password: boolean;
    }>(
      `SELECT u.email,
              EXISTS (SELECT 1 FROM auth_account a
                       WHERE a.user_id = u.id AND a.provider_id = 'credential'
                         AND a.password IS NOT NULL) AS has_password
         FROM instance_admin ia JOIN auth_user u ON u.id = ia.user_id`,
    );
    if (admins.rows.length > 0) {
      const same = admins.rows.find((row) => row.email === email);
      if (same && !same.has_password) return "resent" as const;
      throw new BootstrapError("admin_exists");
    }
    const user = await client.query<{ id: string }>(
      `INSERT INTO auth_user (name, email, email_verified)
       VALUES ($1, $2, true)
       ON CONFLICT (email) DO NOTHING
       RETURNING id`,
      [input.name.trim() || "Instanz-Admin", email],
    );
    const id = user.rows[0]?.id;
    if (!id) throw new BootstrapError("account_exists");
    await client.query("INSERT INTO instance_admin (user_id) VALUES ($1)", [
      id,
    ]);
    return "created" as const;
  });

  await auth.api.requestPasswordReset({
    body: {
      email,
      redirectTo: new URL(NEW_PASSWORD_PATH, readAuthEnv().publicUrl).href,
    },
  });
  return result;
}
