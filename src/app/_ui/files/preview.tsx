import { SafeMarkdown } from "@/app/(app)/workspaces/[id]/projekte/[projectId]/aufgaben/markdown";
import type { FileEntry } from "@/lib/files/entries";
import { TEXT_PREVIEW_BYTES, type TextPreview } from "@/lib/files/preview";
import { isMarkdownName } from "@/lib/files/rules";
import { Icon } from "../icons";
import { FileContent } from "./content";
import { hasPreview, iconOf, imageUrl, isImage } from "./content-type";
import { ImageZoom } from "./image-zoom";
import { fileSize } from "./size";

const PANEL =
  "bg-raise rounded-content flex min-h-64 min-w-0 flex-col items-center gap-3 p-4 text-center md:min-h-96 md:p-7";

/** What a file shows of itself, or why it shows nothing. */
export function Preview({
  file,
  text,
  contentPath,
}: {
  file: FileEntry;
  /** See FileContent. */
  contentPath?: string;
  /** Null for what is no text. */
  text: TextPreview | null;
}) {
  const { id, name, version, scanStatus } = file;
  const contentType = file.contentType!;
  return (
    <section
      aria-label="Vorschau"
      className={`${PANEL} ${text ? "" : "justify-center"}`}
    >
      {scanStatus === "blocked" ? (
        <>
          <h2 className="font-semibold">Diese Datei ist gesperrt</h2>
          <p className="text-muted max-w-md">
            Die Prüfung hat Schadsoftware gefunden. Niemand kann sie öffnen oder
            herunterladen.
          </p>
        </>
      ) : scanStatus === "pending" ? (
        <>
          <h2 className="font-semibold">Diese Datei wird noch geprüft</h2>
          <p className="text-muted max-w-md">
            Die Vorschau erscheint, sobald die Virenprüfung abgeschlossen ist.
          </p>
        </>
      ) : isImage(contentType) ? (
        <ImageZoom
          key={version}
          src={imageUrl(id, version, contentPath)}
          name={name}
        />
      ) : hasPreview(contentType) ? (
        <div className="w-full min-w-0">
          <FileContent
            file={{ id, name, contentType, version }}
            contentPath={contentPath}
          />
        </div>
      ) : text ? (
        <div className="flex w-full min-w-0 flex-col gap-2 text-left">
          {text.isCut && (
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
            {isMarkdownName({ name, contentType }) ? (
              <SafeMarkdown>{text.text}</SafeMarkdown>
            ) : (
              <pre className="text-sm wrap-anywhere whitespace-pre-wrap">
                {text.text}
              </pre>
            )}
          </div>
        </div>
      ) : (
        <>
          <Icon name={iconOf(file)} className="text-muted size-8" />
          <p className="text-muted">
            Für diese Art von Datei gibt es keine Vorschau.
          </p>
        </>
      )}
    </section>
  );
}
