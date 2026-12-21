import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { redactIds } from '../src/lib/report';

// Part of `npm run privacy`: member, tracker and session ids in URLs and JSON. A clean file is one the report
// sanitizer would not change. Prints the text before each find, never the id itself.
const dir = process.argv[2] ?? 'fixtures';
let bad = false;
for (const f of readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((n) => /\.(html|json|md)$/.test(n))) {
  const text = readFileSync(join(dir, f), 'utf8');
  const clean = redactIds(text);
  if (clean === text) continue;
  bad = true;
  let i = 0;
  while (text[i] === clean[i]) i++;
  const line = text.slice(0, i).split('\n').length;
  console.log(`${join(dir, f)}:${line}: id after "${clean.slice(Math.max(0, i - 50), i).replace(/\s+/g, ' ')}"`);
}
process.exit(bad ? 1 : 0);
