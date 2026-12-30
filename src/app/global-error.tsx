"use client";

import { useLayoutEffect } from "react";
import { sans } from "./_ui/font";
import { Shell } from "./_ui/form";
import { applyStoredTheme } from "./_ui/theme-switch";
import { ErrorText, errorTitle } from "./_ui/unexpected-error";
import "./globals.css";

/** Takes the place of the root layout when that fails itself. */
export default function GlobalError({ error }: { error: unknown }) {
  useLayoutEffect(applyStoredTheme, []);
  return (
    <html lang="de" className={sans.variable}>
      <body className="min-h-dvh font-sans antialiased">
        <title>{`${errorTitle} – Qatlas One`}</title>
        <Shell title={errorTitle}>
          {/* Nothing of the page is left that could fetch its content again. */}
          <ErrorText error={error} retry={() => window.location.reload()} />
        </Shell>
      </body>
    </html>
  );
}
