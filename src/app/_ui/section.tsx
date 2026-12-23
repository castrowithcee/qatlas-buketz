"use client";

import { useState, type ReactNode } from "react";
import { Icon } from "./icons";

/** A section of a sheet below the values: a small bold heading and compact lines. */
export const sectionClass = "mt-1.5 flex flex-col gap-1.5 text-sm";
export const sectionHeading = "text-sm font-[650]";

/**
 * A native `<details>`, so that it opens without JavaScript. With `reveal` it opens for what has
 * to be seen. Without JavaScript the content shows where the browser can style it: the answer to
 * a form would otherwise hide in a closed section.
 */
export function Disclosure({
  summary,
  summaryClass = `flex ${sectionHeading}`,
  reveal = false,
  chevron = true,
  children,
}: {
  summary: ReactNode;
  summaryClass?: string;
  reveal?: boolean;
  /** Off where the summary looks like a button with a sign of its own. */
  chevron?: boolean;
  children: ReactNode;
}) {
  // Once opened it stays so: React would close it again when the reason goes.
  const [opened, setOpened] = useState(reveal);
  if (reveal && !opened) setOpened(true);
  return (
    <details
      open={opened || undefined}
      className={`group noscript:details-content:[content-visibility:visible]`}
    >
      <summary
        className={`min-h-target cursor-pointer list-none items-center gap-1.5 [&::-webkit-details-marker]:hidden ${summaryClass}`}
      >
        {chevron && (
          <Icon
            name="chevron"
            className="size-3.5 -rotate-90 group-open:rotate-0"
          />
        )}
        {summary}
      </summary>
      <div className="flex flex-col gap-1.5">{children}</div>
    </details>
  );
}
