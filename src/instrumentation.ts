export async function register(): Promise<void> {
  // In this form the bundler leaves the rest out of what is no Node.js.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { log } = await import("@/lib/log");
    const { refuseTrace } = await import("@/lib/refuse-trace");
    refuseTrace();
    // A wrong value stops the start and does not wait for the first call of the API.
    const { readApiConnections } = await import("@/lib/db");
    readApiConnections();
    const { readDefaultLocale } = await import("@/i18n/default-locale");
    readDefaultLocale();
    const { startPreview } = await import("@/preview");
    startPreview();
    const { startDomainCheck } = await import("@/domain-check/server");
    startDomainCheck();
    log("info", "app started", { service: "app" });
  }
}
