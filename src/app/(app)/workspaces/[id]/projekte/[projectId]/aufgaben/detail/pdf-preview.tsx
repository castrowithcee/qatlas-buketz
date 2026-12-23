"use client";

import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/app/_ui/button";
import { Notice } from "@/app/_ui/form";

// Canvases beyond this stay empty on some phones.
const MAX_PIXELS = 4_000_000;

/**
 * One page at a time on a canvas. The document is only drawn: no scripts run, and there are no
 * form, link or text layers.
 */
// shortcut: no wasm, CMaps and standard fonts are served, so JPEG 2000 or JBIG2 pictures and
// Asian text without embedded fonts can be missing; serve them once such a file turns up.
export default function PdfPreview({
  url,
  name,
}: {
  url: string;
  name: string;
}) {
  const [document, setDocument] = useState<PDFDocumentProxy | null>(null);
  const [number, setNumber] = useState(1);
  const [failed, setFailed] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const abort = new AbortController();
    let destroy: (() => void) | undefined;
    async function load() {
      const [pdfjs, response] = await Promise.all([
        import("pdfjs-dist/legacy/build/pdf.mjs"),
        fetch(url, { signal: abort.signal }),
      ]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = new Uint8Array(await response.arrayBuffer());
      if (abort.signal.aborted) return;
      // Served from this instance with the other static files.
      pdfjs.GlobalWorkerOptions.workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.min.mjs",
        import.meta.url,
      ).toString();
      const task = pdfjs.getDocument({ data });
      destroy = () => void task.destroy();
      const loaded = await task.promise;
      if (!abort.signal.aborted) setDocument(loaded);
    }
    load().catch(() => !abort.signal.aborted && setFailed(true));
    return () => {
      abort.abort();
      destroy?.();
    };
  }, [url]);

  useEffect(() => {
    if (!document) return;
    let task: RenderTask | undefined;
    let left = false;
    async function render() {
      const page = await document!.getPage(number);
      const target = canvas.current;
      if (left || !target) return;
      const size = page.getViewport({ scale: 1 });
      const width = target.parentElement!.clientWidth * window.devicePixelRatio;
      const scale = Math.min(
        width / size.width,
        Math.sqrt(MAX_PIXELS / (size.width * size.height)),
      );
      const viewport = page.getViewport({ scale });
      target.width = viewport.width;
      target.height = viewport.height;
      task = page.render({ canvas: target, viewport });
      await task.promise;
    }
    // A cancelled rendering rejects too.
    render().catch(() => !left && setFailed(true));
    return () => {
      left = true;
      task?.cancel();
    };
  }, [document, number]);

  if (failed) {
    return (
      <Notice tone="error">
        Die Vorschau ist nicht möglich. Lade die Datei herunter.
      </Notice>
    );
  }
  if (!document) return <Notice>Vorschau wird geladen.</Notice>;
  return (
    <div className="flex flex-col gap-2">
      <div className="bg-active rounded-control">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`Seite ${number} von ${document.numPages} aus „${name}“`}
          className="h-auto w-full"
        />
      </div>
      {document.numPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <Button disabled={number === 1} onClick={() => setNumber(number - 1)}>
            Vorherige Seite
          </Button>
          <span role="status">{`Seite ${number} von ${document.numPages}`}</span>
          <Button
            disabled={number === document.numPages}
            onClick={() => setNumber(number + 1)}
          >
            Nächste Seite
          </Button>
        </div>
      )}
    </div>
  );
}
