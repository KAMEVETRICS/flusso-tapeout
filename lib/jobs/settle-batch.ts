// Confirms each settling order on its own: one whose chain check fails is logged and moved to the back
// of the line (defer), so it can neither stop the others nor keep coming first on every tick.
export async function confirmEach(
  ids: string[],
  confirm: (id: string) => Promise<unknown>,
  defer: (id: string) => Promise<void>,
  log: (message: string) => void
): Promise<void> {
  for (const id of ids) {
    try {
      await confirm(id);
    } catch (error) {
      log(`settling order ${id}: the chain check failed and will be retried: ${error instanceof Error ? error.message : String(error)}`);
      await defer(id).catch(() => undefined);
    }
  }
}
