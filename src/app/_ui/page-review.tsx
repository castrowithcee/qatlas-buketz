"use client";

import { useEffect, useId, useRef, useState, useTransition } from "react";
import { REVIEW_DAYS, type PageReview } from "@/lib/pages/review-rules";
import { Avatar } from "./actor";
import { Notice } from "./form";
import { Icon } from "./icons";
import { MenuPopover, type MenuItem } from "./menu";
import { NextReviewSheet } from "./next-review-sheet";
import { PropertyLine, type PropertyState } from "./page-property";
import {
  checkPageReviewAction,
  setPageReviewAction,
  type ReviewAnswer,
} from "./page-review-actions";
import { NO_REVIEW_ANSWER, reviewSaid } from "./page-review-text";
import { PeoplePopover } from "./people-popover";
import { shownDate } from "./read-date";
import { SaveMark } from "./save-state";
import { offerUndo } from "./undo";

export const REVIEW = { name: "Erneut prüfen", icon: "shieldCheck" } as const;

type Props = {
  accountId: string;
  placeId: string;
  pageId: string;
  /** Null while nobody is to check it. */
  review: PageReview | null;
  /** Without it the review is only shown. */
  state?: PropertyState;
};

/** When a page is to be checked again, and by whom. */
export function PageReviewProperty({ state, ...page }: Props) {
  if (state) return <EditedReview {...page} {...state} />;
  const { review } = page;
  if (!review?.dueOn) return null;
  return (
    <>
      <PropertyLine {...REVIEW}>
        <Due review={review} />
      </PropertyLine>
      <PropertyLine name="Verantwortlich" icon="users" below={lost(review)}>
        <Person review={review} />
      </PropertyLine>
    </>
  );
}

function Due({ review }: { review: PageReview | null }) {
  if (!review?.dueOn) return <span className="text-muted">Nie</span>;
  const { isDue, dueOn } = review;
  return (
    <span
      className={`inline-flex items-center gap-1.5 ${isDue ? "text-notice" : ""}`}
    >
      <Icon name={isDue ? "warning" : "shieldCheck"} className="size-4" />
      {isDue ? "Fällig seit" : "Geprüft bis"} {shownDate(dueOn)}
    </span>
  );
}

function Person({ review }: { review: PageReview }) {
  const { responsible } = review;
  if (!responsible) return <span className="text-muted">Niemand</span>;
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Avatar name={responsible.name} id={responsible.id} />
      <span className="min-w-0 wrap-anywhere">{responsible.name}</span>
    </span>
  );
}

const lost = ({ responsible }: PageReview) =>
  !responsible?.hasAccess && (
    <span className="text-muted max-w-xs text-[0.8125rem]">
      {responsible
        ? "Hat keinen Zugriff mehr."
        : "Das Konto gibt es nicht mehr."}{" "}
      Die Verwalter bekommen den Hinweis.
    </span>
  );

function EditedReview({
  accountId,
  placeId,
  pageId,
  review,
  isOpen,
  onOpen,
  onClose,
}: Omit<Props, "state"> & PropertyState) {
  const menuId = useId();
  const peopleId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const person = useRef<HTMLButtonElement>(null);
  /** A press on the button of an open list closes it before the click comes, which must not open it again. */
  const wasChoosing = useRef(false);
  const [choosing, setChoosing] = useState(false);
  const [asking, setAsking] = useState<"date" | "check" | null>(null);
  const [problem, setProblem] = useState<string>();
  const [busy, startTransition] = useTransition();
  const dueOn = review?.dueOn ?? null;

  // Asked for by "Eigenschaft hinzufügen", its own button opens it natively.
  useEffect(() => {
    if (isOpen) menu.current?.showPopover?.();
  }, [isOpen]);

  if (!isOpen && !dueOn && !asking && !problem && !busy) return null;

  const base = {
    days: review?.days ?? null,
    dueOn,
    responsibleId: review?.responsible?.id ?? null,
  };

  async function send(action: () => Promise<ReviewAnswer>) {
    const answer = await action().catch(() => NO_REVIEW_ANSWER);
    if (answer.status === "refused") return answer.message;
    offerUndo({ text: reviewSaid(answer.review, accountId) });
  }
  const run = (action: () => Promise<ReviewAnswer>) => {
    if (busy) return;
    setProblem(undefined);
    startTransition(async () => setProblem(await send(action)));
  };
  const set =
    (change: Parameters<typeof setPageReviewAction>[0]["change"]) => () =>
      setPageReviewAction({ pageId, base, change });
  const check = (next?: string | null) => () =>
    checkPageReviewAction({ pageId, base, dueOn: next });

  const items: MenuItem[] = [
    ...(dueOn
      ? [
          {
            id: "check",
            icon: "check" as const,
            label: review!.days
              ? `Jetzt geprüft, in ${review!.days} Tagen wieder`
              : "Jetzt geprüft",
          },
        ]
      : []),
    ...REVIEW_DAYS.map((days) => ({
      id: String(days),
      icon: "calendar" as const,
      label: `${days} Tagen`,
      group: "Erneut prüfen in",
    })),
    { id: "date", icon: "calendar", label: "Eigenes Datum", separated: true },
    { id: "never", icon: "close", label: "Nie" },
  ];

  function select(id: string) {
    if (id === "date") setAsking("date");
    else if (id === "never") run(set({ dueOn: null }));
    else if (id !== "check") {
      run(set({ days: REVIEW_DAYS.find((days) => String(days) === id)! }));
    } else if (review!.days) run(check());
    else setAsking("check");
  }

  function closePeople() {
    const active = document.activeElement;
    const list = document.getElementById(peopleId);
    if (!active || active === document.body || list?.contains(active)) {
      person.current!.focus();
    }
    setChoosing(false);
  }

  return (
    <>
      <PropertyLine
        {...REVIEW}
        button={{
          ref: trigger,
          popoverTarget: menuId,
          "aria-haspopup": "menu",
          "aria-expanded": isOpen,
        }}
        mark={busy && <SaveMark compact="always" state="saving" />}
        below={problem && <Notice tone="error">{problem}</Notice>}
      >
        <Due review={review} />
      </PropertyLine>
      <MenuPopover
        ref={menu}
        id={menuId}
        label={REVIEW.name}
        items={items}
        anchor={() => trigger.current!.getBoundingClientRect()}
        onClose={() => trigger.current!.focus()}
        onSelect={(item) => select(item.id)}
        onToggle={(open) => (open ? onOpen() : onClose())}
      />
      {dueOn && (
        <PropertyLine
          name="Verantwortlich"
          icon="users"
          button={{
            ref: person,
            "aria-haspopup": "listbox",
            "aria-expanded": choosing,
            "aria-controls": choosing ? peopleId : undefined,
            onPointerDown() {
              wasChoosing.current = choosing;
            },
            onClick() {
              if (wasChoosing.current) closePeople();
              else setChoosing(true);
              wasChoosing.current = false;
            },
          }}
          below={lost(review!)}
        >
          <Person review={review!} />
        </PropertyLine>
      )}
      {choosing && (
        <PeoplePopover
          id={peopleId}
          label="Verantwortlich"
          people={{
            scope: { kind: "viewers", at: { placeIds: [placeId] } },
            known: review?.responsible ? [review.responsible] : [],
          }}
          chosen={base.responsibleId ? [base.responsibleId] : []}
          anchor={() => person.current!.getBoundingClientRect()}
          onClose={closePeople}
          onPick={(responsibleId) => {
            closePeople();
            if (responsibleId !== base.responsibleId) {
              run(set({ responsibleId }));
            }
          }}
        />
      )}
      {asking && (
        <NextReviewSheet
          title={asking === "check" ? "Jetzt geprüft" : "Erneut prüfen"}
          allowNever={asking === "check"}
          error={problem}
          onSend={async (next) => {
            const failed = await send(
              asking === "check" ? check(next) : set({ dueOn: next }),
            );
            setProblem(failed);
            if (!failed) setAsking(null);
          }}
          onClose={() => {
            setAsking(null);
            setProblem(undefined);
          }}
        />
      )}
    </>
  );
}
