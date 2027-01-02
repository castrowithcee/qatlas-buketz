/** The head across everything, and below it the list of channels and one of them side by side. */
export const CHAT_GRID =
  "grid grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] md:grid-cols-[15.75rem_minmax(0,1fr)]";
export const CHAT_HEAD =
  "border-line col-span-full row-start-1 border-b px-4 py-1 md:px-6 md:py-2.5";
/** On a phone in place of the content. */
export const CHAT_LIST =
  "border-line row-start-2 flex min-h-0 min-w-0 flex-col gap-1 overflow-y-auto px-2 pt-2.5 pb-6 md:col-start-1 md:border-r";
/** Beside the list of channels, from its second row on. */
export const CHAT_CONTENT = "row-start-2 min-h-0 min-w-0 md:col-start-2";
