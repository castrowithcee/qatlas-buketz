"use client";

import { useEffect } from "react";
import { useOffered, type Part } from "@/app/_ui/add-part";

type Closing = { onClose: () => void };

/** Opens the fields of a section further down. */
function AskPart({ part, onClose }: Closing & { part: Part }) {
  const open = useOffered()[part];
  useEffect(() => {
    // Behind the menu, which gives the focus back first.
    const timer = setTimeout(() => {
      open?.();
      onClose();
    });
    return () => clearTimeout(timer);
  }, [open, onClose]);
  return null;
}

export const AskParent = ({ onClose }: Closing) => (
  <AskPart part="parent" onClose={onClose} />
);
export const AskProject = ({ onClose }: Closing) => (
  <AskPart part="project" onClose={onClose} />
);
