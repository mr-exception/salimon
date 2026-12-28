import type { GameplayReceipt, GameplayResult } from '../../../core/src/gameplay-network/protocol.ts'

interface AnyPage { readonly kind: string; readonly revision: string; readonly total: number; readonly entries: readonly unknown[] }

/** Read a whole section page by page. `changed` means that it got a newer revision between two pages, so the next snapshot starts over.
 * Nothing means that Core refused, or that `wanted` says nobody needs it any more. */
export async function readPages(kind: 'notebook' | 'chart', ask: (from: number) => Promise<{ readonly status: GameplayReceipt; readonly result?: GameplayResult }>, wanted: () => boolean) {
  const entries: unknown[] = []
  let revision: string | undefined
  for (;;) {
    const { status, result } = await ask(entries.length)
    if (status !== 'accepted' || result?.kind !== kind || !wanted()) return undefined
    const page = result as unknown as AnyPage
    if (revision !== undefined && page.revision !== revision) return 'changed'
    revision = page.revision
    entries.push(...page.entries)
    if (entries.length >= page.total || !page.entries.length) return { revision, entries }
  }
}
