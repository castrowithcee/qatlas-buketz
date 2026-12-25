import type { ReactNode } from "react";
import type { TextPreview } from "@/lib/files/preview";
import { TEXT_PREVIEW_BYTES } from "@/lib/files/rules";
import { fileSize } from "./size";

/** The text of a file as far as it is shown, as it stands there or in the form of `children`. */
export function SourceText({
  name,
  source: { text, isCut },
  children,
}: {
  name: string;
  source: TextPreview;
  children?: ReactNode;
}) {
  return (
    <div className="flex w-full min-w-0 flex-col gap-2 text-left">
      {isCut && (
        <p role="note" className="text-muted text-sm">
          {`Gekürzt: Hier steht nur der Anfang (${fileSize(TEXT_PREVIEW_BYTES)}). Lade die Datei herunter, um alles zu sehen.`}
        </p>
      )}
      <div
        role="region"
        aria-label={`Inhalt von „${name}“`}
        tabIndex={0}
        className="max-h-[65dvh] min-w-0 overflow-auto"
      >
        {children || (
          <pre className="text-sm wrap-anywhere whitespace-pre-wrap">
            {text}
          </pre>
        )}
      </div>
    </div>
  );
}
