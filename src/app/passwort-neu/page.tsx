import type { Metadata } from "next";
import { readAppAddress } from "@/lib/apps/address-rules";
import { APP_PARAM } from "@/lib/auth/routes";
import { Shell } from "../_ui/form";
import { NewPasswordForm } from "./new-password-form";

export const metadata: Metadata = {
  title: "Neues Passwort – Qatlas One",
  // The URL carries the one-time token.
  referrer: "no-referrer",
};

export default async function NewPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{
    token?: string;
    error?: string;
    [APP_PARAM]?: string | string[];
  }>;
}) {
  const { token, error, [APP_PARAM]: app } = await searchParams;
  return (
    <Shell title="Neues Passwort">
      <NewPasswordForm
        token={error ? undefined : token}
        app={readAppAddress(app)}
      />
    </Shell>
  );
}
