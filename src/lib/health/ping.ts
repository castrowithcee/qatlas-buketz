/** Whether a service of the stack answers its health check in time. Never throws. */
export async function pingService(baseUrl: string | URL): Promise<boolean> {
  try {
    const response = await fetch(new URL("/health", baseUrl), {
      redirect: "error",
      signal: AbortSignal.timeout(5_000),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
