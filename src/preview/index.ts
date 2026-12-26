import { readHtmlPreviewUrl } from "@/lib/files/html-preview-url";
import { errorFields, log } from "@/lib/log";
import { createPreview } from "./server";

// Inside the container network only. The reverse proxy passes the whole second domain on to it.
const PORT = 3002;

/** Starts the server of the second domain, if there is one. The app does not start with a wrong one. */
export function startPreview(): void {
  try {
    if (!readHtmlPreviewUrl()) return;
  } catch (error) {
    log("error", "app not started", { reason: (error as Error).message });
    process.exit(1);
  }
  createPreview()
    // The app goes on without it.
    .on("error", (error) =>
      log("error", "HTML preview not started", errorFields(error)),
    )
    .listen(PORT, () => log("info", "HTML preview started", { port: PORT }));
}
