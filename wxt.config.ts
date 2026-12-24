import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { defineConfig } from 'wxt';
import { fontProblem } from './scripts/check-fonts';

// OPENCART_FIXED_ID=1: the same extension with a fixed id, in a folder of its own (docs/fixed-id.md). A different id means a
// different, empty list, so this must never reach .output/chrome-mv3. The key is a public key: safe to commit.
const fixedId = process.env.OPENCART_FIXED_ID === '1';
const PUBLIC_KEY = 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAyCD57ryrAG6wv+BFqrNUDzn1XvrdlghePJrXxgaqzAm2X/w3HZ4M4G9c9ZiRUYLkvU8SbzLUAevrgZxv0BjfaW0rDS0uJGkYQ+NAyo3MERJTqm3vMFT0R9urLv4Dm31lirHL2atfwz3ifCzOxj4qDASztzlRr6RfXkZ7+wBh+yycnHMrnuEOlAKCnK4e9opNsmqb6HMVYo+wLiETyDAV6eHqGpeC3HpaSVSk+zggboqZKhHvFmrUnVwAMa1VRoWqgxBzqUTEI2nzlPKrXAgTEzv7YOZeG3LUojHiyiLXRGHf1T1M5M/gstbqoM9MUa1pJd1urUDB42xTXlhy9uRE+wIDAQAB';

// Made once here, so all parts of one build have the same. A page compares it with the worker's: Chrome can go on with an old worker
// after the folder was replaced, and that one reports the new version number (docs/decisions.md, 108).
const buildId = process.env.VITEST ? '' : Date.now().toString(36) + '-' + randomUUID().slice(0, 8);

export default defineConfig({
  vite: () => ({ define: { __BUILD_ID__: JSON.stringify(buildId) } }),
  srcDir: 'src',
  publicDir: 'src/public', // the icon; its drawing is in docs/icon/final
  outDir: fixedId ? '.output-fixed-id' : '.output',
  hooks: {
    // For every way to build: build, zip and zip:share. Not for dev, which serves the fonts from node_modules.
    'build:done': (wxt) => {
      const problem = wxt.config.command === 'build' && fontProblem(wxt.config.outDir);
      if (!problem) return;
      rmSync(wxt.config.outDir, { recursive: true, force: true }); // so that nobody loads it
      throw new Error(problem);
    },
  },
  manifest: {
    name: 'OpenCart',
    description: 'Save products from any shop into one list, with tags and projects.',
    // <all_urls>: extraction runs on any shop the user opens, and "Open all" injects the variant/qty overlay.
    // alarms: the daily look for newer adapters and for a newer OpenCart, and a second try for a new line that Notion did not confirm.
    permissions: ['storage', 'scripting', 'tabs', 'downloads', 'sidePanel', 'alarms'],
    host_permissions: ['<all_urls>'],
    action: { default_title: 'Save to OpenCart', default_icon: { 16: 'icon/16.png', 32: 'icon/32.png' } },
    ...(fixedId && { key: PUBLIC_KEY }),
  },
});
