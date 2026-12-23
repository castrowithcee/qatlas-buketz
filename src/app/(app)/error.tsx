"use client";

import { AppPage } from "@/app/_ui/app-page";
import {
  ErrorText,
  errorTitle,
  type ErrorPageProps,
} from "@/app/_ui/unexpected-error";

export default function AppError(props: ErrorPageProps) {
  return (
    <AppPage title={errorTitle}>
      <ErrorText {...props} />
    </AppPage>
  );
}
