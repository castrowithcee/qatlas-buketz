/**
 * Look of a compact line with a name and its value. Its container is an `@container`: with large
 * text, name and value stand below each other. Whoever uses it adds `grid`.
 */
export const propertyRow =
  "min-h-target min-w-0 grid-cols-[minmax(0,7rem)_minmax(0,1fr)] content-center items-start py-1 text-left text-sm leading-[1.375rem] @max-[16rem]:grid-cols-1";
export const propertyName = "text-muted min-w-0 pr-2 wrap-anywhere";
/** A value that opens, as one target with its name. */
export const propertyButton =
  "hover:bg-raise aria-expanded:bg-raise rounded-control -ml-2 flex-1 px-2";
/** Heading of an item, larger where the item has more room. */
export const itemTitle =
  "text-lg leading-6 font-[650] md:in-data-[open-as=popup]:text-[1.375rem] md:in-data-[open-as=popup]:leading-[1.875rem] md:in-data-[open-as=whole]:text-[1.625rem] md:in-data-[open-as=whole]:leading-[2.125rem]";
/** Room around its lines, which keeps the first one level with the signs before it. */
export const itemTitleLine =
  "py-1 md:in-data-[open-as=popup]:py-0 md:in-data-[open-as=whole]:py-0";
/** A list without a frame, whose rows are divided by lines. */
export const flatList =
  "divide-line border-line divide-y border-y empty:hidden";
