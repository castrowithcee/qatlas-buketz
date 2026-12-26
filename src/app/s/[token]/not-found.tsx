import type { Metadata } from "next";
import { Shell } from "@/app/_ui/form";
import { notPublicTitle } from "../answers";

export const metadata: Metadata = { title: notPublicTitle };

/** The same for a link that never was, one that has ended and a page that does not belong to it. */
export default function NotPublic() {
  return (
    <Shell title={notPublicTitle}>
      <p>Der Link stimmt nicht, oder die Freigabe wurde beendet.</p>
    </Shell>
  );
}
