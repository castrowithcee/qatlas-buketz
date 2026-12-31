import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { connectPathFor } from "@/lib/auth/connect-return";
import { LICENSES_PATH, PAGE_QUERY_HEADER } from "@/lib/auth/routes";
import { Notice, Shell } from "../_ui/form";
import { connectErrorText, EXPIRED_REQUEST } from "../verbinden/words";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Anmelden – Qatlas One" };

export default async function SignInPage() {
  const query = (await headers()).get(PAGE_QUERY_HEADER) ?? "";
  const params = new URLSearchParams(query);
  // Set by a sign-in of an assistant only, see src/proxy.ts.
  const to = params.has("sig") ? await connectPathFor(query) : null;
  const error = params.get("error");
  return (
    <Shell title="Anmelden">
      {error !== null && (
        <Notice tone="error">{connectErrorText(error)}</Notice>
      )}
      {params.has("sig") && !to && (
        <Notice tone="error">{EXPIRED_REQUEST}</Notice>
      )}
      <SignInForm to={to ?? undefined} />
      <Link
        href={LICENSES_PATH}
        className="min-h-target inline-flex items-center text-sm underline"
      >
        Quellcode und Lizenzen
      </Link>
    </Shell>
  );
}
