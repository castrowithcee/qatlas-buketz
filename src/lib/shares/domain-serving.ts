import { readAuthEnv } from "@/lib/auth/config";
import { queryInTime } from "@/lib/db";
import { readHtmlPreviewUrl } from "@/lib/files/html-preview-url";
import { isInstanceDomain, normalizeDomainName } from "./domain-name";
import { readPublic } from "./public-access";

/** Every name that was confirmed as the domain of a teamspace once. Waits for no visitor. */
export async function listDomainNames(): Promise<Set<string>> {
  const { rows } = await queryInTime<{ name: string }>(
    "SELECT name FROM app.public_domain_names() AS name",
  );
  return new Set(rows.map(({ name }) => name));
}

/**
 * The link of the public teamspace that a domain serves right now, null for every other name. The
 * link is a secret, as everywhere. host is a name without a port. Throws like readPublic.
 */
export async function getDomainLink(host: string): Promise<string | null> {
  const hostname = normalizeDomainName(host);
  if (
    !hostname ||
    isInstanceDomain(hostname, readAuthEnv().publicUrl, readHtmlPreviewUrl())
  ) {
    return null;
  }
  const { rows } = await readPublic((client) =>
    client.query<{ link: string | null }>(
      "SELECT app.read_public_domain($1) AS link",
      [hostname],
    ),
  );
  return rows[0]!.link;
}
