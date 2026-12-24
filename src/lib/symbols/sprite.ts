/// <reference types="next/image-types/global" />
import sprite from "./symbols.svg";

/** For <svg viewBox="0 0 24 24"><use href=…/></svg>. The address changes with the content of the file. */
export const symbolHref = (name: string) => `${sprite.src}#${name}`;
