/** Writes adapters/schema.json (JSON Schema of the adapter format) from the zod schema. npm run gen:schema */
import { writeFileSync } from 'node:fs';
import { z } from 'zod';
import { AdapterSchema } from '../src/lib/adapter-schema';

writeFileSync('adapters/schema.json', JSON.stringify(z.toJSONSchema(AdapterSchema, { io: 'input', unrepresentable: 'any' }), null, 2) + '\n');
console.log('wrote adapters/schema.json');
