"use client";

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import type { PageReview } from "@/lib/pages/review-rules";
import type { IconName } from "./icons";
import { Menu } from "./menu";
import { LABELS, PageLabels, type LabelsOfPage } from "./page-labels";
import { ADDS_PROPERTY, type PropertyState } from "./page-property";
import { PageReviewProperty, REVIEW } from "./page-review";
import { PROPERTY_ASKED } from "./property-ask";

/**
 * What somebody has set on a page, between its title and the text, and the way to add more. A property is an entry in
 * `properties`; its line is nothing as long as there is no value. A line below them all shows only with one.
 */
export function PageProperties({
  canChange,
  review,
  ...page
}: LabelsOfPage & { canChange: boolean; review: PageReview | null }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!canChange && open !== null) setOpen(null);
  const add = useRef<HTMLSpanElement>(null);
  /** Without one a property is only shown. */
  const stateOf = (id: string): PropertyState | undefined =>
    canChange
      ? {
          isOpen: open === id,
          onOpen: () => setOpen(id),
          // Another one may be open already when this one hears that it was closed.
          onClose: () => setOpen((now) => (now === id ? null : now)),
        }
      : undefined;

  const properties: {
    id: string;
    name: string;
    icon: IconName;
    line: ReactNode;
  }[] = [
    {
      id: "labels",
      ...LABELS,
      line: <PageLabels {...page} state={stateOf("labels")} />,
    },
    {
      id: "review",
      ...REVIEW,
      line: (
        <PageReviewProperty
          accountId={page.accountId}
          placeId={page.place.id}
          pageId={page.pageId}
          review={review}
          state={stateOf("review")}
        />
      ),
    },
  ];

  useEffect(() => {
    if (!canChange) return;
    const ask = () => {
      const button = add.current!.querySelector("button")!;
      button.scrollIntoView({ block: "nearest" });
      button.click();
    };
    window.addEventListener(PROPERTY_ASKED, ask);
    return () => window.removeEventListener(PROPERTY_ASKED, ask);
  }, [canChange]);

  return (
    <div className="border-rule flex flex-wrap items-start gap-x-7 gap-y-1 empty:hidden has-[[data-property]]:border-b has-[[data-property]]:pb-3">
      {properties.map(({ id, line }) => (
        <Fragment key={id}>{line}</Fragment>
      ))}
      {canChange && (
        <span
          ref={add}
          {...ADDS_PROPERTY}
          className="flex self-end noscript:hidden"
        >
          <Menu
            label="Eigenschaft hinzufügen"
            look="quiet"
            icon="plus"
            className="-ml-1.5 px-1.5! text-[0.8125rem] font-normal! max-md:min-h-[44px]! md:pointer-fine:opacity-0 md:pointer-fine:group-hover/page:opacity-100 md:pointer-fine:focus-visible:opacity-100 md:pointer-fine:aria-expanded:opacity-100"
            items={properties.map(({ id, name, icon }) => ({
              id,
              label: name,
              icon,
            }))}
            onSelect={setOpen}
          >
            Eigenschaft
          </Menu>
        </span>
      )}
    </div>
  );
}
