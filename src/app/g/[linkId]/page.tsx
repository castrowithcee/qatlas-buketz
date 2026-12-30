import type { Metadata } from "next";
import { GuestPage } from "../guest-page";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Geteiltes Board – Qatlas One" };

/** The same for every address: only the browser knows the secret and asks whether it opens anything. */
export default async function GuestBoardPage({
  params,
}: {
  params: Promise<{ linkId: string }>;
}) {
  return <GuestPage linkId={(await params).linkId} />;
}
