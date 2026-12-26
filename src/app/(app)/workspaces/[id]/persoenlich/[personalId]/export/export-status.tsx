"use client";

import { useEffect, useRef, type ReactNode } from "react";

/**
 * How the export stands. Stays in place through every state, so that a screen reader hears the change,
 * and takes the focus when the button that had it is gone with the state before.
 */
export function ExportStatus({
  state,
  className,
  children,
}: {
  state: string;
  className?: string;
  children: ReactNode;
}) {
  const text = useRef<HTMLParagraphElement>(null);
  const shown = useRef(state);
  useEffect(() => {
    if (shown.current === state) return;
    shown.current = state;
    if (document.activeElement === document.body) text.current?.focus();
  }, [state]);
  return (
    <p ref={text} role="status" tabIndex={-1} className={className}>
      {children}
    </p>
  );
}
