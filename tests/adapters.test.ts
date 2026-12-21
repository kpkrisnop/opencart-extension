import { describe, expect, it } from 'vitest';
import { formatSite, listSites, testSite } from '../scripts/adapter-test-lib';

// Every adapter in adapters/ must validate and pass every fixture of its site.
describe('site adapters vs fixtures', () => {
  for (const site of listSites(process.cwd())) {
    it(site, async () => {
      const r = await testSite(process.cwd(), site);
      expect(r.ok, formatSite(r)).toBe(true);
    });
  }
});
