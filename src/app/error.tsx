"use client";

import { Shell } from "./_ui/form";
import {
  ErrorText,
  errorTitle,
  type ErrorPageProps,
} from "./_ui/unexpected-error";

/** Pages outside the app frame, and the frame itself. */
export default function PageError(props: ErrorPageProps) {
  return (
    <Shell title={errorTitle}>
      <ErrorText {...props} />
    </Shell>
  );
}
