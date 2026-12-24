"use client";

import { useState } from "react";

/** Audio or video, or what there is to do when this browser cannot play it. */
export function Media({
  kind,
  src,
  name,
}: {
  kind: "audio" | "video";
  src: string;
  name: string;
}) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <p role="status" className="text-muted">
        Dieser Browser kann die Datei nicht abspielen. Lade sie herunter.
      </p>
    );
  }
  const shared = {
    src,
    controls: true,
    preload: "metadata" as const,
    "aria-label": name,
    onError: () => setFailed(true),
  };
  return kind === "audio" ? (
    <audio {...shared} className="w-full" />
  ) : (
    <video {...shared} playsInline className="mx-auto max-h-[65dvh] w-full" />
  );
}
