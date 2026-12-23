import { AdapterSchema, parseAdapter, type Adapter } from './adapter-schema';

// Adapters are data (MV3 forbids remote code). These ones come with the program; newer ones are downloaded by shops.ts.
const modules = import.meta.glob(['../../adapters/*.json', '!../../adapters/schema.json', '!../../adapters/index.json'], { eager: true, import: 'default' });

export const bundled: Adapter[] = Object.entries(modules).flatMap(([path, json]) => {
  try { return [parseAdapter(json)]; } catch (e) { console.error('OpenCart: invalid adapter', path, e); return []; }
});

/** Why the newest version of a shop is not in use. newer: it has an option this program does not know. late: the index and the file are not of the same version yet. */
export interface ShopProblem { version: number; why: 'newer' | 'broken' | 'unreachable' | 'late' }
/** Kept in extension storage, which is closed to page scripts (background.ts). */
export interface ShopsState {
  /** Checked again at each use: another version of the program may have stored them. */
  downloaded: unknown[];
  /** Per site. */
  problems: Record<string, ShopProblem>;
  /** The last check that read the index and tried every newer file. */
  full?: number;
  /** Last check, and what came of it. */
  at?: number;
  result?: string;
}
export const SHOPS_KEY = 'shops';
export const getShops = async (): Promise<ShopsState> => ({ downloaded: [], problems: {}, ...((await browser.storage.local.get(SHOPS_KEY))[SHOPS_KEY] as object | undefined) });

/** Per site the highest valid version. The one that came with the program wins a tie. */
export function newest(own: Adapter[], downloaded: unknown[]): Adapter[] {
  const use = new Map(own.map((a) => [a.site, a]));
  for (const json of downloaded) {
    const a = AdapterSchema.safeParse(json).data;
    if (a && a.version > (use.get(a.site)?.version ?? 0)) use.set(a.site, a);
  }
  return [...use.values()];
}

/** Shops whose productId already names the size or colour. Follows the adapters in use: loadAdapters() fills it again. */
export const idPerVariantSites = new Set<string>();
function follow(adapters: Adapter[]): Adapter[] {
  idPerVariantSites.clear();
  for (const a of adapters) if (a.idPerVariant) idPerVariantSites.add(a.site);
  return adapters;
}
follow(bundled);

/** The adapters in use. Fails only when extension storage cannot be read; the ones known before then stay in use. */
export const loadAdapters = async (): Promise<Adapter[]> => follow(newest(bundled, (await getShops()).downloaded));
