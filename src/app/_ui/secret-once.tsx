"use client";

import { useState, type ReactNode } from "react";
import { Button } from "./button";

/** A secret that the server tells only once. `children` say what it is for. */
export function SecretOnce({
  secret,
  copy,
  testId,
  autoFocus,
  children,
}: {
  secret: string;
  /** Of the button. */
  copy: string;
  testId: string;
  /** For a secret that takes the place of its form. */
  autoFocus?: boolean;
  children: ReactNode;
}) {
  const [copied, setCopied] = useState("");
  async function toClipboard() {
    try {
      await navigator.clipboard.writeText(secret);
      setCopied("Kopiert.");
    } catch {
      setCopied("Kopieren ging nicht. Markiere den Text und kopiere ihn.");
    }
  }
  return (
    <div className="border-control rounded-box flex flex-col items-start gap-2 border p-3">
      <p className="text-sm wrap-anywhere">{children}</p>
      <code
        data-testid={testId}
        className="block max-w-full text-sm break-all select-all"
      >
        {secret}
      </code>
      <Button
        onClick={toClipboard}
        autoFocus={autoFocus}
        className="text-sm noscript:hidden"
      >
        {copy}
      </Button>
      <p role="status" className="text-sm">
        {copied}
      </p>
    </div>
  );
}
