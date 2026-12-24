"use client";

import dynamic from "next/dynamic";
import { Notice } from "@/app/_ui/form";
import { fileContentPath } from "@/lib/auth/routes";
import { imageUrl, PDF } from "./content-type";

// Only in the browser, and only once a PDF is opened: the server must never load the library.
const PdfPreview = dynamic(() => import("./pdf-preview"), {
  ssr: false,
  loading: () => <Notice>Vorschau wird geladen.</Notice>,
});

/** The content of a file that `hasPreview`. */
export function FileContent({
  file,
}: {
  file: { id: string; name: string; contentType: string; version: number };
}) {
  const { id, name, contentType, version } = file;
  return contentType === PDF ? (
    <PdfPreview key={version} url={fileContentPath(id)} name={name} />
  ) : (
    // next/image would fetch it again on the server, without the session.
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={imageUrl(id, version)}
      alt={name}
      className="mx-auto max-h-[65dvh] max-w-full object-contain"
    />
  );
}
