import Link from "next/link";
import type { ComponentProps, ReactNode } from "react";
import { AppPage } from "@/app/_ui/app-page";
import { buttonClass } from "@/app/_ui/button";
import { EmptyState } from "@/app/_ui/empty-state";
import { propertyName, propertyRow } from "@/app/_ui/property";
import { inspectionPath } from "@/lib/auth/routes";
import type { Inspection } from "@/lib/inspection";
import { IsOver } from "./guard";

const OVERVIEW = "Übersicht des Bereichs";

type At = { workspaceId: string; inspectionId: string };

/** A page of one object. Its way back leads to the overview, which is only noted once it is taken. */
export function ObjectPage({
  workspaceId,
  inspectionId,
  ...page
}: At & Omit<ComponentProps<typeof AppPage>, "back" | "crumb">) {
  const back = {
    href: inspectionPath(workspaceId, inspectionId),
    prefetch: false as const,
  };
  return (
    <AppPage
      {...page}
      back={{ ...back, label: "Zurück zur Übersicht des Bereichs" }}
      crumb={{ ...back, label: OVERVIEW }}
    />
  );
}

/** In place of an object that the inspection does not show, or because it is over. */
export function NotShown({
  inspection,
  workspaceId,
  inspectionId,
}: At & { inspection: Inspection | null }) {
  if (!inspection) return <IsOver />;
  return (
    <main className="mx-auto w-full max-w-2xl p-4 md:p-6">
      <EmptyState
        title="Nicht gefunden"
        action={
          <Link
            href={inspectionPath(workspaceId, inspectionId)}
            prefetch={false}
            className={buttonClass()}
          >
            {OVERVIEW}
          </Link>
        }
      >
        Das gibt es in diesem Bereich nicht.
      </EmptyState>
    </main>
  );
}

export function Section({
  title,
  isWide = false,
  children,
}: {
  title: string;
  /** A list with the whole width of the page. */
  isWide?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      data-wide={isWide || undefined}
      className="flex min-w-0 flex-col gap-1.5"
    >
      <h2 className="text-sm font-[650]">{title}</h2>
      {children}
    </section>
  );
}

/** What an object lies in, from the top down. */
export function Above({
  workspaceId,
  inspectionId,
  label,
  objects,
}: At & {
  label: string;
  objects: {
    kind: "page" | "base" | "base_table";
    id: string;
    name: string;
  }[];
}) {
  if (objects.length === 0) return null;
  return (
    <nav aria-label={label}>
      <ol className="text-muted flex flex-wrap gap-x-1.5 text-sm">
        {objects.map(({ kind, id, name }) => (
          <li key={id} className="flex min-w-0 items-center gap-1.5">
            <Link
              href={inspectionPath(workspaceId, inspectionId, { kind, id })}
              prefetch={false}
              className="hover:text-fg min-h-target inline-flex items-center wrap-anywhere"
            >
              {name}
            </Link>
            <span aria-hidden="true">/</span>
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Names with their values, without those that are empty. */
export function Facts({ items }: { items: [string, ReactNode][] }) {
  const filled = items.filter(([, value]) => value);
  if (filled.length === 0) return null;
  return (
    <dl className="@container max-w-2xl">
      {filled.map(([name, value], at) => (
        <div key={at} className={`grid ${propertyRow}`}>
          <dt className={propertyName}>{name}</dt>
          <dd className="min-w-0 wrap-anywhere whitespace-pre-line">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
