import type { Metadata } from "next";
import { readAppAddress } from "@/lib/apps/address-rules";
import { APP_PARAM } from "@/lib/auth/routes";
import { Shell } from "../_ui/form";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = { title: "Passwort vergessen – Qatlas One" };

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [APP_PARAM]?: string | string[] }>;
}) {
  const app = readAppAddress((await searchParams)[APP_PARAM]);
  return (
    <Shell title="Passwort vergessen">
      <ForgotPasswordForm app={app} />
    </Shell>
  );
}
