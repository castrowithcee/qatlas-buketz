"use client";

import { usePathname, useSelectedLayoutSegment } from "next/navigation";
import type { ComponentProps } from "react";
import { AccountMenu } from "@/app/_ui/account-menu";
import { useAppReturn } from "@/app/_ui/app-return";
import { AppBar } from "@/app/_ui/apps/app-bar";
import { SeenAsMenu } from "./seen-as";

type Account = { id: string; name: string; signOutTo: string };

/** For whoever has no other way to it. The settings of the account lead back to the page that is shown. */
function AppAccount({ account }: { account: Account }) {
  useAppReturn({
    accountId: account.id,
    address: usePathname(),
    inSettings: false,
    isSettings: () => false,
    fallback: account.signOutTo,
  });
  return (
    <AccountMenu
      account={{ ...account, admin: false }}
      signOutTo={account.signOutTo}
      isCompact
    />
  );
}

/** The head of the app at its own address, which names the page that is shown. */
export function AppHead({
  seenAs,
  account,
  ...props
}: Omit<ComponentProps<typeof AppBar>, "current" | "children"> & {
  /** For whoever may choose with whose eyes to see it. */
  seenAs?: Omit<ComponentProps<typeof SeenAsMenu>, "pageId">;
  account?: Account;
}) {
  const pageId = useSelectedLayoutSegment();
  return (
    <AppBar {...props} current={pageId ?? props.pages[0]?.id}>
      {(seenAs || account) && (
        <>
          {seenAs && <SeenAsMenu {...seenAs} pageId={pageId} />}
          {account && <AppAccount account={account} />}
        </>
      )}
    </AppBar>
  );
}
