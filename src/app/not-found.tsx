import type { Metadata } from "next";
import { Shell } from "./_ui/form";
import { NotFoundText, notFoundTitle } from "./_ui/not-found";

export const metadata: Metadata = { title: `${notFoundTitle} – Qatlas One` };

/** Any address that no page belongs to, and pages outside the app frame. */
export default function NotFound() {
  return (
    <Shell title={notFoundTitle}>
      <NotFoundText />
    </Shell>
  );
}
