import { readAuthEnv } from "@/lib/auth/config";
import { teamspacePath } from "@/lib/auth/routes";
import { query } from "@/lib/db";
import { sendMail, type Mail } from "@/lib/mail";
import { lookupProof } from "./domain-proof";

/** What the worker does for domains of public teamspaces. */

/** The mail to one of those who manage. The database queues it, see app.tell_of_public_domain. */
export const DOMAIN_MAIL_JOB = "domains.mail";

/** Lookups at the same time. */
const AT_ONCE = 4;

type Due = { id: string; hostname: string; proof: string };

/** Checks the records of all domains that are due, a few at a time, and ends those missing too long. */
export async function tendPublicDomains(
  stopping: () => boolean = () => false,
  look: typeof lookupProof = lookupProof,
): Promise<void> {
  while (!stopping()) {
    const { rows } = await query<Due>(
      "SELECT id, hostname, proof FROM app.claim_public_domains($1)",
      [AT_ONCE],
    );
    await Promise.all(
      rows.map(async ({ id, hostname, proof }) => {
        const found = await look(hostname, proof);
        // Without an answer it is tried again when it is due next.
        if (found === "unknown") return;
        await query("SELECT app.note_public_domain($1, $2, $3, $4)", [
          id,
          hostname,
          proof,
          found === "found",
        ]);
      }),
    );
    if (rows.length < AT_ONCE) return;
  }
}

type Told = {
  email: string;
  hostname: string;
  teamspaceId: string;
  teamspace: string;
  workspaceId: string;
  lostAt: Date | string;
};

export function domainMail(told: Told, ended: boolean, publicUrl: URL): Mail {
  const until = new Date(
    new Date(told.lostAt).getTime() + 7 * 24 * 3600 * 1000,
  );
  const day = new Intl.DateTimeFormat("de-DE", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(until);
  return {
    to: told.email,
    subject: ended
      ? `Qatlas One: ${told.hostname} wird nicht mehr ausgeliefert`
      : `Qatlas One: DNS-Nachweis für ${told.hostname} fehlt`,
    text: [
      ended
        ? `Der DNS-Nachweis für ${told.hostname} hat sieben Tage lang gefehlt. Der Teamspace „${told.teamspace}“ ist unter dieser Domain nicht mehr erreichbar. Sobald der Eintrag wieder da ist, wird die Domain erneut bestätigt.`
        : `Der DNS-Eintrag, der ${told.hostname} für den Teamspace „${told.teamspace}“ nachweist, fehlt. Die Domain wird noch bis zum ${day} ausgeliefert.`,
      new URL(teamspacePath(told.workspaceId, told.teamspaceId), publicUrl)
        .href,
    ].join("\n\n"),
  };
}

/** Nothing without a mail server. A failure is tried again as a job. */
export async function mailDomainManager(
  payload: unknown,
  deliver: (mail: Mail) => Promise<void> = sendMail,
): Promise<void> {
  if (!process.env.SMTP_HOST) return;
  const { domainId, event, accountId } = payload as {
    domainId: string;
    event: string;
    accountId: string;
  };
  const {
    rows: [told],
  } = await query<Told>(
    `SELECT email, hostname, teamspace_id AS "teamspaceId", teamspace, workspace_id AS "workspaceId", lost_at AS "lostAt"
       FROM app.public_domain_mail($1, $2)`,
    [domainId, accountId],
  );
  if (!told) return;
  await deliver(
    domainMail(told, event === "domain_ended", readAuthEnv().publicUrl),
  );
}
