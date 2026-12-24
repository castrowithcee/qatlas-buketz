"use client";

import dynamic from "next/dynamic";
import { Notice } from "@/app/_ui/form";
import { fileContentPath } from "@/lib/auth/routes";
import { imageUrl, isImage, PDF } from "./content-type";
import { Media } from "./media";

// Only in the browser, and only once a PDF is opened: the server must never load the library.
const PdfPreview = dynamic(() => import("./pdf-preview"), {
  ssr: false,
  loading: () => <Notice>Vorschau wird geladen.</Notice>,
});

/** The content of a file that `hasPreview`. */
export function FileContent({
  file,
  contentPath = fileContentPath(file.id),
}: {
  file: { id: string; name: string; contentType: string; version: number };
  /** Where it comes from for whoever does not see it by its own rights. */
  contentPath?: string;
}) {
  const { id, name, contentType, version } = file;
  if (contentType === PDF) {
    return <PdfPreview key={version} url={contentPath} name={name} />;
  }
  if (!isImage(contentType)) {
    return (
      <Media
        key={version}
        kind={contentType.startsWith("audio/") ? "audio" : "video"}
        src={imageUrl(id, version, contentPath)}
        name={name}
      />
    );
  }
  return (
    // next/image would fetch it again on the server, without the session.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imageUrl(id, version, contentPath)}
      alt={name}
      className="mx-auto max-h-[65dvh] max-w-full object-contain"
    />
  );
}
