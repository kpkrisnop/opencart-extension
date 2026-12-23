/** Writes adapters/index.json (file, site and version of every adapter). npm run gen:index */
import { writeFileSync } from 'node:fs';
import { adapterIndex } from './adapter-test-lib';

writeFileSync('adapters/index.json', JSON.stringify(adapterIndex('.'), null, 2) + '\n');
console.log('wrote adapters/index.json');
