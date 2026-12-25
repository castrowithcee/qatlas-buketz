import type { AppPage } from "@/lib/apps/format";

/** What is set of the page while no block is chosen. */
export function PageSettings({ page }: { page: AppPage }) {
  return (
    <div>
      <h2 className="text-[0.8125rem] font-semibold">Seite</h2>
      <p className="text-sm wrap-anywhere">{page.name}</p>
      <p className="text-muted mt-2 text-xs">
        Wähle einen Baustein, um ihn einzustellen.
      </p>
    </div>
  );
}
