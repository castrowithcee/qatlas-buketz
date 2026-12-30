import type { Metadata } from "next";
import Link from "next/link";
import { HOME_PATH, LIBRARY_NOTICES_PATH } from "@/lib/auth/routes";
import { appVersion } from "@/lib/health/version";
import { sourceLinks } from "@/lib/licenses/source";
import { buttonClass } from "../_ui/button";
import { Shell } from "../_ui/form";

export const metadata: Metadata = {
  title: "Quellcode und Lizenzen – Qatlas One",
};

export default function LicensesPage() {
  const version = appVersion();
  const { source, license } = sourceLinks(version);
  return (
    <Shell title="Quellcode und Lizenzen">
      <p className="text-sm break-words">
        Version {version}. Qatlas One ist freie Software unter der GNU Affero
        General Public License, Version 3 (AGPL-3.0).
      </p>
      <div className="flex flex-col gap-3">
        <a href={source} className={buttonClass()}>
          Quellcode
        </a>
        <a href={license} className={buttonClass()}>
          Lizenztext der AGPL-3.0
        </a>
        <a href={LIBRARY_NOTICES_PATH} className={buttonClass()}>
          Hinweise der enthaltenen Bibliotheken
        </a>
      </div>
      <Link
        href={HOME_PATH}
        className="min-h-target inline-flex items-center text-sm underline"
      >
        Zu Qatlas One
      </Link>
    </Shell>
  );
}
