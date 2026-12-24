"use client";

import { useState } from "react";
import { Button } from "@/app/_ui/button";

/** The drawing of a board, as wide as the page or as large as it was drawn. */
export function BoardDrawing({ name, svg }: { name: string; svg: string }) {
  const [isWhole, setWhole] = useState(true);
  return (
    <div data-wide className="flex min-w-0 flex-col items-start gap-2">
      <Button aria-pressed={!isWhole} onClick={() => setWhole(!isWhole)}>
        Originalgröße
      </Button>
      {/* Only the output of the renderer: in the document, as an image of its own would load no pictures. */}
      <div
        role="region"
        aria-label={`Board „${name}“`}
        tabIndex={0}
        className={`border-line rounded-box max-h-[75dvh] w-full overflow-auto border ${isWhole ? "[&>svg]:h-auto [&>svg]:max-w-full" : "[&>svg]:max-w-none"}`}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    </div>
  );
}
