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
/** An item: as a whole page on a wide screen its values stand in a frame beside the text. */
export const itemColumns =
  "item-wide:grid item-wide:grid-cols-[minmax(0,1fr)_18.5rem] item-wide:grid-rows-[auto_1fr] item-wide:gap-x-11 flex min-w-0 flex-1 flex-col gap-4";
export const itemValues =
  "item-wide:border-line item-wide:rounded-content item-wide:col-start-2 item-wide:row-span-2 item-wide:row-start-1 item-wide:self-start item-wide:border item-wide:px-4 item-wide:py-2 @container flex flex-col";
/** A list without a frame, whose rows are divided by lines. */
export const flatList =
  "divide-line border-line divide-y border-y empty:hidden";
