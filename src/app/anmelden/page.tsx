import type { Metadata } from "next";
import Link from "next/link";
import { LICENSES_PATH } from "@/lib/auth/routes";
import { Shell } from "../_ui/form";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Anmelden – Buketz" };

export default function SignInPage() {
  return (
    <Shell title="Anmelden">
      <SignInForm />
      <Link
        href={LICENSES_PATH}
        className="min-h-target inline-flex items-center text-sm underline"
      >
        Quellcode und Lizenzen
      </Link>
    </Shell>
  );
}
