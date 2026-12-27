import Link from "next/link";
import { Icon, type IconName } from "@/app/_ui/icons";
import {
  workspaceMembersPath,
  workspacePublicSharesPath,
} from "@/lib/auth/routes";
import type { ExternalAccess } from "@/lib/workspaces/external-access";

type Row = {
  icon: IconName;
  label: string;
  /** Undefined where the account gets no names. */
  names?: string;
  count: number;
  href?: string;
};

export function ExternalAccessSection({
  workspaceId,
  access,
}: {
  workspaceId: string;
  access: ExternalAccess;
}) {
  const { externalNames, publicLinks, openInvitations } = access;
  // Names and the way to the members come together with members.manage.
  const members = externalNames ? workspaceMembersPath(workspaceId) : undefined;
  const rows: Row[] = [
    {
      icon: "account",
      label: "Externe mit Konto",
      names: externalNames ? externalNames.join(", ") || "Niemand" : undefined,
      count: access.externalAccounts,
      href: members,
    },
    {
      icon: "globe",
      label: "Öffentliche Links",
      names: publicLinks.map(({ name }) => name).join(", ") || "Keine",
      count: publicLinks.length,
      href: access.endsPublicLinks
        ? workspacePublicSharesPath(workspaceId)
        : undefined,
    },
    ...(openInvitations === null
      ? []
      : [
          {
            icon: "mail" as const,
            label: "Offene Einladungen",
            count: openInvitations,
            href: members,
          },
        ]),
  ];
  const line =
    "border-rule flex min-h-14 items-center gap-3 border-t px-1 py-1.5";

  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h2 className="text-base font-semibold">Zugriff von außen</h2>
      <ul className="border-rule border-b">
        {rows.map(({ icon, label, names, count, href }) => {
          const content = (
            <>
              <Icon name={icon} className="text-muted size-4 shrink-0" />
              <span className="min-w-0 flex-1 wrap-anywhere">
                <span className="block font-[550]">{label}</span>
                {names && (
                  <span className="text-muted block text-[0.8125rem]">
                    {names}
                  </span>
                )}
              </span>
              <span className="tabular-nums">
                {count.toLocaleString("de-DE")}
              </span>
            </>
          );
          return (
            <li key={label}>
              {href ? (
                <Link href={href} className={`${line} hover:bg-raise`}>
                  {content}
                </Link>
              ) : (
                <div className={line}>{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
