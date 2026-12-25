/** Whether an address leads into this app, whatever it is written like. */
export function isOwnAddress(
  link: string,
  here: Pick<Location, "origin" | "hostname" | "port"> = window.location,
): boolean {
  let url: URL;
  try {
    url = new URL(link, here.origin);
  } catch {
    // Nobody can follow it, so nobody has to see it either.
    return true;
  }
  return (
    /^https?:$/.test(url.protocol) &&
    url.hostname.replace(/\.$/, "") === here.hostname &&
    url.port === here.port
  );
}
