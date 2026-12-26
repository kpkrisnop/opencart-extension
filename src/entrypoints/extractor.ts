import type { Adapter } from '@/lib/adapter-schema';
import { extractPage, type ExtractOptions, type ExtractResult } from '@/lib/extract';
import { sanitizedHtml } from '@/lib/report';

/** Injected on demand by the popup (scripting.executeScript). Exposes the engine to later func calls in the same isolated world. */
export default defineUnlistedScript(() => {
  (globalThis as any).__opencart = {
    /** The popup passes the adapters in use: a page script cannot read extension storage. */
    extract: (adapters: Adapter[], fallback: Adapter[], data?: ExtractOptions['data']): Promise<ExtractResult> => extractPage(document, location.href, adapters, { fallback, data }),
    snapshot: (): string => sanitizedHtml(document),
  };
});
