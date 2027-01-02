import type { ReactNode } from "react";
import { BOARD_GRID } from "../boards/board-grid";
import { BoardColumn, LANES } from "../lane";
import type { AnyPresentation } from "../presentations";

// The forms of contents that are still loading. Each marks its width as the content does, see PlacePage.

/** A form only shows what comes. It can neither be used nor is it read out. */
export const OUT_OF_REACH = { inert: true, "aria-hidden": true } as const;

export const Bone = ({ className }: { className: string }) => (
  <span data-bone className={`bg-hover rounded-control block ${className}`} />
);

const WIDTHS = ["w-3/5", "w-2/5", "w-1/2", "w-1/3", "w-3/4", "w-2/5"];
export const times = (count: number, one: (at: number) => ReactNode) =>
  Array.from({ length: count }, (_, at) => one(at));
export const Line = ({
  at,
  className = "h-3.5",
}: {
  at: number;
  className?: string;
}) => (
  <Bone className={`${className} max-w-full ${WIDTHS[at % WIDTHS.length]}`} />
);

/** The bar of the views, as high as ViewBar. */
export const ViewBarBones = () => (
  <div className="min-h-target flex items-center gap-5 px-2.5">
    <Bone className="h-4 w-28" />
    <Bone className="h-4 w-20 max-md:hidden" />
    <span className="ml-auto flex gap-4">
      {times(3, (at) => (
        <Bone key={at} className="size-4" />
      ))}
    </span>
  </div>
);

const Wide = ({ children }: { children: ReactNode }) => (
  <div data-wide className="flex min-w-0 flex-col gap-2">
    {children}
  </div>
);

/** Rows with a sign and a name, as in a list of tasks. */
export const ListBones = () => (
  <Wide>
    <div>
      <div className="flex min-h-9 items-center">
        <Bone className="h-4 w-32" />
      </div>
      {times(8, (at) => (
        <div
          key={at}
          className="border-rule flex min-h-[2.6875rem] items-center gap-2.5 border-t pl-2 max-md:min-h-[3.3125rem] max-md:pl-0"
        >
          <Bone className="size-[1.125rem] shrink-0 rounded-full!" />
          <span className="min-w-0 flex-1">
            <Line at={at} />
          </span>
          <Bone className="h-3.5 w-20 shrink-0 max-md:hidden" />
        </div>
      ))}
    </div>
  </Wide>
);

/** A table as DataTable shows it: on a phone one line for each row. */
export const TableBones = () => (
  <Wide>
    <div>
      <div className="flex h-8 items-center gap-2.5 px-2 max-md:hidden">
        <Bone className="h-3 w-16" />
      </div>
      {times(8, (at) => (
        <div
          key={at}
          className="border-rule flex h-11 items-center gap-2.5 border-t px-2 max-md:h-15 max-md:px-0"
        >
          <Bone className="size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <Line at={at} />
          </span>
          {times(3, (column) => (
            <Bone key={column} className="h-3.5 w-24 max-md:hidden" />
          ))}
        </div>
      ))}
    </div>
  </Wide>
);

/** Rows of two lines behind a sign, as hits and notifications are. */
export const RowBones = () => (
  <div>
    {times(7, (at) => (
      <div key={at} className="border-rule flex gap-3 border-t px-1 py-3.5">
        <Bone className="size-5 shrink-0" />
        <span className="flex min-w-0 flex-1 flex-col gap-2">
          <Line at={at} />
          <Line at={at + 3} className="h-3" />
        </span>
      </div>
    ))}
  </div>
);

const LaneBones = () => (
  <Wide>
    <div className={LANES}>
      {[4, 2, 3, 1].map((cards, lane) => (
        <BoardColumn
          key={lane}
          id={`loading-${lane}`}
          name=""
          label={<Bone className="h-4 w-24" />}
        >
          {times(cards, (at) => (
            <li
              key={at}
              className="border-line bg-bg rounded-box flex flex-col gap-3 border px-3 py-3"
            >
              <Line at={at} />
              <Bone className="h-3 w-16" />
            </li>
          ))}
        </BoardColumn>
      ))}
    </div>
  </Wide>
);

const MonthBones = () => (
  <Wide>
    <div className="min-h-target flex items-center">
      <Bone className="h-4 w-32" />
    </div>
    <div className="md:border-line grid grid-cols-7 md:auto-rows-[6.75rem] md:border-t md:border-l">
      {times(35, (at) => (
        <div
          key={at}
          className="md:border-line flex flex-col gap-2 max-md:min-h-[2.875rem] max-md:items-center max-md:pt-2.5 md:border-r md:border-b md:p-2"
        >
          <Bone className="size-4" />
          {at % 3 === 1 && <Bone className="h-4 w-4/5 max-md:hidden" />}
        </div>
      ))}
    </div>
  </Wide>
);

const ChartBones = () => (
  <Wide>
    <div className="min-h-target flex items-center justify-end">
      <Bone className="h-4 w-40" />
    </div>
    <div className="border-line -mx-4 border-y md:-mx-6">
      <div className="border-line h-12 border-b" />
      {times(8, (at) => (
        <div
          key={at}
          className="border-rule flex h-10 items-center border-b max-md:h-12 pointer-coarse:h-12"
        >
          <span className="border-line flex h-full w-[min(16.5rem,45%)] shrink-0 items-center border-r px-4 md:px-6">
            <Line at={at} />
          </span>
          <span
            className="min-w-0 flex-1"
            style={{ paddingInlineStart: `${(at * 13) % 50}%` }}
          >
            <Bone className="h-5 w-2/5" />
          </span>
        </div>
      ))}
    </div>
  </Wide>
);

const DiagramBones = () => (
  <Wide>
    <Bone className="my-1 h-5 w-48" />
    <Bone className="h-80 w-full max-w-4xl" />
  </Wide>
);

/** The content below a bar of views. */
const VIEWS: Record<AnyPresentation, () => ReactNode> = {
  list: ListBones,
  board: LaneBones,
  table: TableBones,
  calendar: MonthBones,
  gantt: ChartBones,
  gallery: () => <TileBones />,
  chart: DiagramBones,
};

/** In the presentation of the address, or the usual one of the page. */
export const viewBones = (usual: AnyPresentation) =>
  function ViewBones({
    presentation = usual,
  }: {
    presentation?: AnyPresentation;
  }) {
    const View = VIEWS[presentation];
    return <View />;
  };

/** Pages of a place as a tree. */
export const TreeBones = () => (
  <div data-wide>
    {times(7, (at) => (
      <div
        key={at}
        className="border-rule flex min-h-[2.625rem] items-center gap-2 border-t pl-8 pointer-coarse:min-h-[3.125rem] pointer-coarse:pl-11"
      >
        <Bone className="size-4 shrink-0" />
        <span className="min-w-0 flex-1">
          <Line at={at} />
        </span>
      </div>
    ))}
  </div>
);

export const TileBones = () => (
  <div data-wide className={BOARD_GRID}>
    {times(6, (at) => (
      <div
        key={at}
        className="border-line rounded-content overflow-hidden border"
      >
        <div className="h-[140px] md:h-[150px]" />
        <div className="border-line flex flex-col gap-2 border-t px-3.5 py-3">
          <Line at={at} />
          <Bone className="h-3 w-24" />
        </div>
      </div>
    ))}
  </div>
);

/**
 * A conversation: messages end above the field to write in. Without `data-fill`, which would also size the old page
 * around it.
 */
export const ConversationBones = () => (
  <div
    data-flush
    className="flex min-h-0 flex-1 flex-col justify-end gap-5 px-4 pb-3 md:px-[1.375rem] md:pb-[1.125rem]"
  >
    {times(5, (at) => (
      <div key={at} className="flex gap-2.5">
        <Bone className="size-8 shrink-0 rounded-full!" />
        <span className="flex min-w-0 flex-1 flex-col gap-2">
          <Bone className="h-3.5 w-28" />
          <Line at={at} />
        </span>
      </div>
    ))}
    <div className="border-control rounded-box h-20 shrink-0 border" />
  </div>
);

/** What PlaceSettings has around the content of its pages. */
export const PLACE_SETTINGS_CONTENT =
  "flex w-full max-w-3xl min-w-0 flex-col gap-7 p-4 md:px-6";

/** The second row of tabs, as high as TabNav with `isBelow`. */
export const SettingsBarBones = () => (
  <div
    data-flush
    className="border-line flex h-[2.375rem] shrink-0 items-center gap-4 overflow-hidden border-b px-4 max-md:h-11 md:px-6"
  >
    {["w-16", "w-36", "w-14", "w-24"].map((width) => (
      <Bone key={width} className={`h-3.5 shrink-0 ${width}`} />
    ))}
  </div>
);

/** Headings with fields below them. */
export const FieldBones = () =>
  times(3, (at) => (
    <div key={at} className="flex flex-col gap-3">
      <Bone className="h-4 w-36" />
      <Line at={at + 1} />
      <Bone className="h-target w-full max-w-sm" />
    </div>
  ));

export const SettingsBones = () => (
  <div className={PLACE_SETTINGS_CONTENT}>
    <FieldBones />
  </div>
);
