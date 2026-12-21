import { parseAdapter, type Adapter } from './adapter-schema';

// Adapters are data bundled at build time (MV3 forbids remote code).
const modules = import.meta.glob(['../../adapters/*.json', '!../../adapters/schema.json'], { eager: true, import: 'default' });

export const adapters: Adapter[] = Object.entries(modules).flatMap(([path, json]) => {
  try { return [parseAdapter(json)]; } catch (e) { console.error('OpenCart: invalid adapter', path, e); return []; }
});
