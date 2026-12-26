import { cache } from "react";
import { readDomainPath } from "@/lib/auth/routes";
import { getDomainLink } from "@/lib/shares/domain-serving";

/** Once per request. Not what src/proxy.ts remembers, so that nothing outlives the share. */
const linkOf = cache(getDomainLink);

/** What PublicPage shows at an address of the domain. Nothing for an empty token or ID. */
export async function domainPage(host: string, segment = "") {
  const domainPath = `/${segment}`;
  const asked = readDomainPath(domainPath);
  return {
    token: (await linkOf(host)) ?? "",
    pageId: asked?.kind === "page" ? asked.pageId : "",
    domainPath,
  };
}
