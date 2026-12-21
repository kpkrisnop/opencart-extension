import { adapters } from '@/lib/adapters';
import { extractPage, type ExtractResult } from '@/lib/extract';
import { sanitizedHtml } from '@/lib/report';

/** Injected on demand by the popup (scripting.executeScript). Exposes the engine to later func calls in the same isolated world. */
export default defineUnlistedScript(() => {
  (globalThis as any).__opencart = {
    extract: (): Promise<ExtractResult> => extractPage(document, location.href, adapters),
    snapshot: (): string => sanitizedHtml(document),
  };
});
