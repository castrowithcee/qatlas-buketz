import { isIP } from "node:net";
import { domainToASCII } from "node:url";

/** As app.public_domain.hostname. Leaves room for the label of the record. */
const HOSTNAME =
  /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const MAX_LENGTH = 245;

/**
 * Lower case, Punycode, without a dot at the end. Null for what is no domain name of its own: an
 * address, a name without a dot, a wildcard or anything with a scheme, port or path.
 */
export function normalizeDomainName(input: string): string | null {
  const text = input.trim().replace(/\.$/, "");
  if (!text || text.length > 1000 || /[\s/\\:@?#%*[\]]/.test(text)) return null;
  const name = domainToASCII(text);
  return name.length <= MAX_LENGTH && !isIP(name) && HOSTNAME.test(name)
    ? name
    : null;
}

/**
 * Whether the name is the domain of the instance, lies below it or above it, or is the second one, on which
 * HTML files run and nothing else is ever shown.
 */
export function isInstanceDomain(
  name: string,
  publicUrl: URL,
  htmlPreviewUrl: URL | null,
): boolean {
  const own = publicUrl.hostname.replace(/\.$/, "");
  return (
    name === own ||
    name.endsWith(`.${own}`) ||
    own.endsWith(`.${name}`) ||
    name === htmlPreviewUrl?.hostname
  );
}
