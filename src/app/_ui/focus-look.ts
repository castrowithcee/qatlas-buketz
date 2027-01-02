const KEY = "last-input";
const MOVING = /^(Tab|Arrow(Up|Down|Left|Right))$/;

/**
 * Notes on the page whether it was last used by a pointer, which browsers do not tell for fields: for them
 * `:focus-visible` always applies. Without this note every focus is clearly marked.
 */
export function watchFocusLook({ document, sessionStorage }: Window) {
  const root = document.documentElement;
  const set = (isPointer: boolean) => {
    if (isPointer === root.hasAttribute("data-pointer")) return;
    root.toggleAttribute("data-pointer", isPointer);
    try {
      sessionStorage.setItem(KEY, isPointer ? "pointer" : "key");
    } catch {
      // Without storage the next page begins with the clear mark.
    }
  };
  try {
    if (sessionStorage.getItem(KEY) === "pointer") set(true);
  } catch {
    // See above.
  }
  document.addEventListener("pointerdown", () => set(true), true);
  document.addEventListener(
    "keydown",
    ({ key, target }) => {
      if (!MOVING.test(key)) return;
      // In a text the arrows move the cursor and not the focus.
      if (key !== "Tab" && target instanceof HTMLElement && isText(target)) {
        return;
      }
      set(false);
    },
    true,
  );
}

const isText = (element: HTMLElement) =>
  element.isContentEditable ||
  element instanceof HTMLTextAreaElement ||
  (element instanceof HTMLInputElement &&
    !/^(checkbox|radio|range|button|submit|reset|color|file)$/.test(
      element.type,
    ));
