"use client";

import { useRouter } from "next/navigation";
import { ACCOUNT_PATH, NOTIFICATIONS_PATH } from "@/lib/auth/routes";
import { Menu, type MenuItem } from "./menu";
import { useSignOut } from "./sign-out-button";
import { chooseTheme, useTheme } from "./theme-switch";
import { THEMES, type Theme } from "./theme";
import { UnreadBadge, UnreadText } from "./unread";
import { Mark } from "./workspace-mark";

export type NavAccount = {
  id: string;
  name: string;
  /** Of the instance. */
  admin: boolean;
  /** Without the second factor the instance answers no admin. */
  hasTotp?: boolean;
};

const THEME_ITEMS = {
  system: { label: "Wie das System", icon: "monitor" },
  light: { label: "Hell", icon: "sun" },
  dark: { label: "Dunkel", icon: "moon" },
} as const;

export function AccountMenu({
  account,
  unread,
  signOutTo,
  isCompact = false,
}: {
  account: Pick<NavAccount, "id" | "name">;
  /** Of the notifications, where they have no place of their own. */
  unread?: number;
  /** In place of the general sign-in. */
  signOutTo?: string;
  /** Only the sign of the account, where there is no room for the name. */
  isCompact?: boolean;
}) {
  const router = useRouter();
  const theme = useTheme("system");
  const { signOut, dialog } = useSignOut(account.id, signOutTo);
  const items: MenuItem[] = [
    ...THEMES.map((id) => ({
      id,
      ...THEME_ITEMS[id],
      group: "Darstellung",
      checked: id === theme,
    })),
    ...(unread === undefined
      ? []
      : [
          {
            id: NOTIFICATIONS_PATH,
            label: (
              <span className="flex items-center gap-2">
                <span>
                  Hinweise
                  <UnreadText count={unread} />
                </span>
                <UnreadBadge count={unread} />
              </span>
            ),
            icon: "bell" as const,
            separated: true,
          },
        ]),
    {
      id: ACCOUNT_PATH,
      label: "Persönliche Einstellungen",
      icon: "account",
      separated: unread === undefined,
    },
    { id: "sign-out", label: "Abmelden", icon: "signOut", separated: true },
  ];
  return (
    <>
      <Menu
        label="Konto"
        items={items}
        look="quiet"
        className={
          isCompact ? "px-2!" : "w-full justify-start! px-2! text-left"
        }
        onSelect={(id) => {
          if (id === "sign-out") void signOut();
          else if (id.startsWith("/")) router.push(id);
          else chooseTheme(id as Theme);
        }}
      >
        <Mark name={account.name} round />
        <span className={isCompact ? "sr-only" : "min-w-0 flex-1 truncate"}>
          {account.name}
        </span>
      </Menu>
      {dialog}
    </>
  );
}
