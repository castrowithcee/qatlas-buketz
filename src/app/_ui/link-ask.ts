/** The menu in the head of a page asks its links, further down, to offer linking. */
export const LINK_ASKED = "buketz:link";

export const askToLink = () => window.dispatchEvent(new Event(LINK_ASKED));
