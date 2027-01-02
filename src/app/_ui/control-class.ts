/** Look of text inputs, textareas and selects. */
export const controlClass =
  "border-control bg-bg text-fg min-h-9 w-full min-w-0 rounded-control border px-[0.6875rem] py-1 text-sm pointer-coarse:min-h-11";

/** Look of a textarea whose text is saved without a button, see `.quiet-text`. */
export const quietTextClass =
  "quiet-text text-fg min-h-24 w-full min-w-0 px-[0.6875rem] py-1 text-sm";

/** Beside `controlClass`, for a field whose list or calendar is open. */
export const openFieldClass =
  "in-data-pointer:aria-expanded:border-muted not-in-data-pointer:aria-expanded:border-accent not-in-data-pointer:aria-expanded:ring-accent not-in-data-pointer:aria-expanded:ring-1";
