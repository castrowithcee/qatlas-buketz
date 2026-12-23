import {
  ACCOUNT_PATH,
  HOME_PATH,
  KNOWLEDGE_PATH,
  NOTIFICATIONS_PATH,
} from "@/lib/auth/routes";
import type { IconName } from "./icons";

export type NavEntry = { title: string; href: string; icon: IconName };

export const NAV_ENTRIES: readonly NavEntry[] = [
  { title: "Projekte", href: HOME_PATH, icon: "projects" },
  { title: "Wissen", href: KNOWLEDGE_PATH, icon: "knowledge" },
  { title: "Hinweise", href: NOTIFICATIONS_PATH, icon: "bell" },
  { title: "Konto", href: ACCOUNT_PATH, icon: "account" },
];
