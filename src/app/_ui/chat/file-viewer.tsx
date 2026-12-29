import { fileContentPath } from "@/lib/auth/routes";
import { isHtmlName } from "@/lib/files/rules";
import { Button, buttonClass } from "../button";
import { FileContent } from "../files/content";
import { hasPreview, imageUrl, isImage } from "../files/content-type";
import { HtmlPreview } from "../files/html-preview";
import { ImageZoom } from "../files/image-zoom";
import { Icon } from "../icons";
import { Sheet } from "../sheet";
import { ScanNote } from "../uploads/scan-note";
import type { ChatFile } from "./api";

/** A file of a message, whose content everybody who reads that may get. It never has another version. */
export function FileViewer({
  file,
  onStore,
  onClose,
}: {
  file: ChatFile;
  /** Null where it lies in a place already. */
  onStore: (() => void) | null;
  onClose: () => void;
}) {
  const { id, name, contentType, scanStatus } = file;
  return (
    <Sheet wide title={name} footer={null} onClose={onClose}>
      {isImage(contentType) ? (
        <ImageZoom src={imageUrl(id, 1)} name={name} />
      ) : hasPreview(contentType) ? (
        <FileContent file={{ id, name, contentType, version: 1 }} />
      ) : isHtmlName(file) ? (
        <HtmlPreview id={id} name={name} />
      ) : (
        <p className="text-muted">
          Für diese Art von Datei gibt es keine Vorschau.
        </p>
      )}
      {scanStatus === "unscanned" && (
        <ScanNote status={scanStatus} version={1} finding={null} />
      )}
      <div className="flex flex-wrap gap-2">
        <a href={fileContentPath(id)} download className={buttonClass()}>
          <Icon name="download" />
          Herunterladen
        </a>
        {onStore && (
          <Button icon="files" onClick={onStore}>
            In Dateien ablegen
          </Button>
        )}
      </div>
    </Sheet>
  );
}
