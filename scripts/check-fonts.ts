import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

/** Vite does not fail on a font it cannot find: it leaves the address as it is, and every text silently gets another font.
 *  The fonts are those named in base.css. Returns what is wrong, or null. */
export function fontProblem(outDir: string, css = readFileSync('src/ui/base.css', 'utf8')): string | null {
  const wanted = [...css.matchAll(/url\("([^"]+)\.woff2"\)/g)].map((m) => basename(m[1]!));
  const dir = join(outDir, 'assets'), files = existsSync(dir) ? readdirSync(dir) : [];
  const built = files.filter((f) => f.endsWith('.css')).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n');
  const missing = wanted.filter((name) => !files.some((f) => f.startsWith(name + '-') && f.endsWith('.woff2') && statSync(join(dir, f)).size > 0 && built.includes(f)));
  if (wanted.length && !missing.length) return null;
  return `The build in ${outDir} is not usable and was deleted: ${wanted.length ? 'it lacks the font ' + missing.map((n) => n + '.woff2').join(' and ') : 'no font is named in src/ui/base.css'}. Run "npm install", then build again.`;
}
