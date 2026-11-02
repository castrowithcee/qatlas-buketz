import type { Metadata } from "next";
import { Shell } from "../_ui/form";
import { ForgotPasswordForm } from "./forgot-password-form";

export const metadata: Metadata = { title: "Passwort vergessen – Buketz" };

export default function ForgotPasswordPage() {
  return (
    <Shell title="Passwort vergessen">
      <ForgotPasswordForm />
    </Shell>
  );
}
