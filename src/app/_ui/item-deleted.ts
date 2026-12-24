"use client";

import { createContext, useContext } from "react";

/** Whether the open item around it is deleted and stays only to be read. */
export const ItemDeleted = createContext(false);

/** For what a disabled fieldset does not stop: the editor, and what is shown outside of the item. */
export const useIsDeleted = () => useContext(ItemDeleted);
