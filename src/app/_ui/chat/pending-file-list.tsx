import { useCallback } from "react";
import { Button } from "../button";
import { iconOf, isImage } from "../files/content-type";
import { fileSize } from "../files/size";
import { Icon } from "../icons";
import { UploadProgress } from "../uploads/upload-list";
import { useUploads } from "../uploads/uploads";
import { stateOf, type FileState, type PendingFile } from "./pending-files";

/** A picture that is still on this device, small. */
function Thumbnail({ file }: { file: File }) {
  const show = useCallback(
    (image: HTMLImageElement) => {
      const url = URL.createObjectURL(file);
      image.src = url;
      return () => URL.revokeObjectURL(url);
    },
    [file],
  );
  // eslint-disable-next-line @next/next/no-img-element
  return <img ref={show} alt="" className="size-full object-cover" />;
}

/** Files on their way to a message, each with its progress or why it is not there. */
export function PendingFileList({
  label,
  scope,
  files,
  onRemove,
  onRetry,
}: {
  label: string;
  /** Of their uploads. */
  scope: string;
  files: PendingFile[];
  /** Of a message that is on its way, only for what is not uploaded. */
  onRemove: (file: PendingFile, state: FileState) => (() => void) | null;
  onRetry?: (file: PendingFile) => void;
}) {
  const uploads = useUploads(scope);
  return (
    <ul
      aria-label={label}
      className="grid w-full min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-1.5"
    >
      {files.map((file) => {
        const { key, name, size, contentType } = file;
        const state = stateOf(file, uploads);
        const local = uploads.find((one) => one.key === key)?.file;
        const remove = onRemove(file, state);
        const isRunning = state.status === "running";
        return (
          <li
            key={key}
            data-pending={state.status}
            className="border-line bg-surface rounded-control flex min-h-12 min-w-0 items-center gap-2 border p-1 text-sm"
          >
            <span className="bg-active text-muted flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-[0.375rem]">
              {local && isImage(contentType) ? (
                <Thumbnail file={local} />
              ) : (
                <Icon name={iconOf({ kind: "file", contentType })} />
              )}
            </span>
            <div className="min-w-0 flex-1">
              <p data-tip={name} className="truncate leading-5">
                {name}
              </p>
              <div className="text-xs leading-4">
                {isRunning ? (
                  <UploadProgress name={name} value={state.progress} />
                ) : state.status === "failed" ? (
                  <p role="alert" className="text-negative wrap-anywhere">
                    {state.message}
                  </p>
                ) : (
                  <p className="text-muted">{fileSize(size)}</p>
                )}
              </div>
            </div>
            {onRetry && state.status === "failed" && state.canRetry && (
              <Button
                look="quiet"
                icon="redo"
                label={`Erneut hochladen: „${name}“`}
                onClick={() => onRetry(file)}
              />
            )}
            {remove && (
              <Button
                look="quiet"
                icon="close"
                label={`${isRunning ? "Abbrechen" : "Entfernen"}: „${name}“`}
                onClick={remove}
              />
            )}
          </li>
        );
      })}
    </ul>
  );
}
