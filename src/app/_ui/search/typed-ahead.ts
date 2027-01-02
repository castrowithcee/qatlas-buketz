type Typed = {
  text: string;
  selection: [number | null, number | null];
  hasFocus: boolean;
};

let left: (Typed & { path: string }) | null = null;

/**
 * For the field that stands in for the one of a page while that loads, at the moment it goes. React puts the page in
 * its place within the same commit, so the page has taken it before the next promise runs. Whatever else came leaves
 * nothing behind.
 */
export function leaveTyped(path: string, field: HTMLInputElement) {
  left = {
    path,
    text: field.value,
    selection: [field.selectionStart, field.selectionEnd],
    hasFocus: document.activeElement === field,
  };
  queueMicrotask(() => {
    left = null;
  });
}

/** In a layout effect of the first render of the page with this path. */
export const typedAhead = (path: string): Typed | null =>
  left?.path === path ? left : null;
