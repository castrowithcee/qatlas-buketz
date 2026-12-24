import type { Metadata } from "next";
import { Shell } from "@/app/_ui/form";

export const dynamic = "force-dynamic";

const title = "Geteiltes Board";
export const metadata: Metadata = { title: `${title} – Buketz` };

/** The same for every address: only the browser knows the secret and asks whether it opens anything. */
export default function GuestBoardPage() {
  return (
    <Shell title={title}>
      <p>Das Board wird geöffnet.</p>
    </Shell>
  );
}
