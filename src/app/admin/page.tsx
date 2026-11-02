import type { Metadata } from "next";
import Link from "next/link";
import { requireInstanceAdmin } from "@/lib/auth/page";
import { Shell } from "../_ui/form";
import { SignOutButton } from "../_ui/sign-out-button";

export const metadata: Metadata = { title: "Administration – Buketz" };

export default async function AdminPage() {
  const session = await requireInstanceAdmin();
  return (
    <Shell title="Administration">
      <p className="text-muted text-sm">Angemeldet als {session.user.email}</p>
      <p>Hier legst du künftig Workspaces an und lädst Personen ein.</p>
      <div className="flex gap-3">
        <Link href="/" className="border-line rounded-md border px-4 py-2.5">
          Start
        </Link>
        <SignOutButton />
      </div>
    </Shell>
  );
}
