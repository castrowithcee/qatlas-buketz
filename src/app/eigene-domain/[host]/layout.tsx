import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ICON_PATHS } from "@/lib/auth/routes";

/** Takes out what the root layout says about the app: it is not there on such a domain. */
export const metadata: Metadata = {
  description: null,
  manifest: null,
  appleWebApp: null,
  icons: ICON_PATHS.small,
};

export default function DomainLayout({ children }: { children: ReactNode }) {
  return children;
}
