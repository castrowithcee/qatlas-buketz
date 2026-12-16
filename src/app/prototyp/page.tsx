import type { Metadata } from "next";
import { Suspense } from "react";
import { requireSession } from "@/lib/auth/page";
import { THEME_SCRIPT } from "../_ui/theme-switch";
import { Prototype } from "./prototype";

export const metadata: Metadata = { title: "Prototyp – Buketz" };

export default async function PrototypePage() {
  await requireSession();
  return (
    <>
      <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      <Suspense>
        <Prototype />
      </Suspense>
    </>
  );
}
