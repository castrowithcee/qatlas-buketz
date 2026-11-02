/** Release version baked into the image (build argument APP_VERSION); "dev" for unversioned builds. */
export function appVersion(): string {
  return process.env.APP_VERSION?.trim() || "dev";
}
