import { Unreadable } from "./limits";
import type { TextSink } from "./text";

/** Text only: document scripts never run, the sandbox of pdfjs is not even bundled. */
export async function readPdf(data: Buffer, sink: TextSink): Promise<void> {
  // Bundled and set as global: pdfjs would otherwise look for its worker file at run time.
  // @ts-expect-error the worker module has no types
  const worker = await import("pdfjs-dist/legacy/build/pdf.worker.mjs");
  (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = worker;
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  try {
    // shortcut: no cMapUrl, so text in predefined CJK encodings is missing. Ship the cmaps if needed.
    const document = await getDocument({
      data: new Uint8Array(data),
      disableFontFace: true,
      useSystemFonts: false,
      useWorkerFetch: false,
      useWasm: false,
      enableXfa: false,
      verbosity: 0,
    }).promise;
    for (let i = 1; i <= document.numPages && !sink.truncated; i++) {
      const page = await document.getPage(i);
      sink.section(`page:${i}`);
      for (const item of (await page.getTextContent()).items) {
        if ("str" in item) sink.add(item.str + (item.hasEOL ? "\n" : ""));
      }
      sink.add("\n");
      page.cleanup();
    }
  } catch (error) {
    throw new Unreadable(
      (error as Error).name === "PasswordException" ? "password" : "damaged",
    );
  }
}
