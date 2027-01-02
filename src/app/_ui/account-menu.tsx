"use client";

import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { ACCOUNT_PATH, NOTIFICATIONS_PATH } from "@/lib/auth/routes";
import { Menu, type MenuItem } from "./menu";
import { TroubleDot } from "./mode-switch";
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

const THEME_ICONS = { system: "monitor", light: "sun", dark: "moon" } as const;

export function AccountMenu({
  account,
  unread,
  signOutTo,
  isCompact = false,
  instance,
  hasTrouble = false,
}: {
  account: Pick<NavAccount, "id" | "name">;
  /** Of the notifications, where they have no place of their own. */
  unread?: number;
  /** In place of the general sign-in. */
  signOutTo?: string;
  /** Only the sign of the account, where there is no room for the name. */
  isCompact?: boolean;
  /** Where the administration of the instance was left, for its admin elsewhere. */
  instance?: string;
  /** Whether the overview of the instance knows of a trouble. */
  hasTrouble?: boolean;
}) {
  const router = useRouter();
  const t = useTranslations("frame");
  const theme = useTheme("system");
  const { signOut, dialog } = useSignOut(account.id, signOutTo);
  const items: MenuItem[] = [
    ...(instance
      ? [
          {
            id: instance,
            label: (
              <span className="flex flex-col">
                <span className="font-semibold">
                  {t("instanceAdministration")}
                </span>{" "}
                <span className="text-muted text-xs">
                  {t(hasTrouble ? "oneTrouble" : "instanceAdmin")}
                </span>
              </span>
            ),
            icon: "server" as const,
          },
        ]
      : []),
    ...THEMES.map((id) => ({
      id,
      label: t(`theme.${id}`),
      icon: THEME_ICONS[id],
      group: t("appearance"),
      separated: !!instance && id === THEMES[0],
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
                  {t("nav.notifications.title")}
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
      label: t("accountSettings"),
      icon: "account",
      separated: unread === undefined,
    },
    {
      id: "sign-out",
      label: t("signOut.action"),
      icon: "signOut",
      separated: true,
    },
  ];
  return (
    <>
      <Menu
        label={t("account")}
        items={items}
        look="quiet"
        className={
          isCompact ? "relative px-2!" : "w-full justify-start! px-2! text-left"
        }
        onSelect={(id) => {
          if (id === "sign-out") void signOut();
          else if (id.startsWith("/")) router.push(id);
          else chooseTheme(id as Theme);
        }}
      >
        <span data-tip={isCompact ? account.name : undefined}>
          <Mark name={account.name} round />
        </span>
        <span className={isCompact ? "sr-only" : "min-w-0 flex-1 truncate"}>
          {account.name}
          {hasTrouble && <span className="sr-only">{t("trouble")}</span>}
        </span>
        {hasTrouble && (
          <TroubleDot className="outline-ground absolute top-0.5 right-0.5 outline-2" />
        )}
      </Menu>
      {dialog}
    </>
  );
}
