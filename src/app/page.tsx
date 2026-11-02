import { PRODUCT_NAME } from "@/lib/projects";

export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-3 p-6">
      <h1 className="text-3xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="text-muted">Projektmanagement für unterwegs.</p>
    </main>
  );
}
