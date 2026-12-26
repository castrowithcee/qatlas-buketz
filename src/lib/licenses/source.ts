const REPOSITORY = "https://github.com/castrowithcee/qatlas-buketz";

/** AGPL-3.0 section 13: where users of this instance get the source of what runs here. */
export function sourceLinks(
  version: string,
  env: Record<string, string | undefined> = process.env,
): { source: string; license: string } {
  const own = env.SOURCE_URL?.trim();
  if (own) {
    const url = URL.parse(own);
    if (url?.protocol !== "https:" && url?.protocol !== "http:") {
      throw new Error("Environment variable SOURCE_URL must use http or https");
    }
    // The address is shown to everybody.
    if (url.username || url.password) {
      throw new Error(
        "Environment variable SOURCE_URL must not contain credentials",
      );
    }
    // Only the operator knows the layout there, so no path to the license file can be derived.
    return {
      source: url.href,
      license: "https://www.gnu.org/licenses/agpl-3.0.html",
    };
  }
  const release = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(version);
  return {
    source: release ? `${REPOSITORY}/tree/v${version}` : REPOSITORY,
    license: `${REPOSITORY}/blob/${release ? `v${version}` : "main"}/LICENSE`,
  };
}
