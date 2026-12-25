export async function register(): Promise<void> {
  // In this form the bundler leaves the rest out of what is no Node.js.
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { log } = await import("@/lib/log");
    const { startPreview } = await import("@/preview");
    startPreview();
    log("info", "app started", { service: "app" });
  }
}
