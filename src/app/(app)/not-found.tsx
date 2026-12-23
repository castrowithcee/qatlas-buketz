import { currentActor } from "./own-workspaces";
import { NotFoundPage } from "./not-found-page";

export default async function NotFound() {
  const actor = await currentActor();
  return <NotFoundPage accountId={actor?.accountId} />;
}
