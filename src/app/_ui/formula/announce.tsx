"use client";

import { useEffect, useState } from "react";

const PAUSE = 800;

/** Reads a text aloud once it has not changed for a moment, so that nobody hears every state while typing. */
export function Announce({ text }: { text: string }) {
  const [said, setSaid] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setSaid(text), PAUSE);
    return () => clearTimeout(timer);
  }, [text]);
  return (
    <p role="status" className="sr-only">
      {said}
    </p>
  );
}
