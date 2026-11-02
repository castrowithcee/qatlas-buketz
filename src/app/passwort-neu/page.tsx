import type { Metadata } from "next";
import { Shell } from "../_ui/form";
import { NewPasswordForm } from "./new-password-form";

export const metadata: Metadata = {
  title: "Neues Passwort – Buketz",
  // The URL carries the one-time token.
  referrer: "no-referrer",
};

export default async function NewPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; error?: string }>;
}) {
  const { token, error } = await searchParams;
  return (
    <Shell title="Neues Passwort">
      <NewPasswordForm token={error ? undefined : token} />
    </Shell>
  );
}
