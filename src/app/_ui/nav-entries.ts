import { ACCOUNT_PATH, HOME_PATH } from "@/lib/auth/routes";
import type { IconName } from "./icons";

export type NavEntry = { title: string; href: string; icon: IconName };

export const NAV_ENTRIES: readonly NavEntry[] = [
  { title: "Projekte", href: HOME_PATH, icon: "projects" },
  { title: "Konto", href: ACCOUNT_PATH, icon: "account" },
];
