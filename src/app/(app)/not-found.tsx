import { AppPage } from "@/app/_ui/app-page";
import { NotFoundText, notFoundTitle } from "@/app/_ui/not-found";

export default function NotFound() {
  return (
    <AppPage title={notFoundTitle}>
      <NotFoundText />
    </AppPage>
  );
}
