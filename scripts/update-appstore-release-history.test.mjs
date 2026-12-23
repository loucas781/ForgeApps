import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractPageVersionHistory } from './update-appstore-release-history.mjs';

const app = { fallbackStoreUrl: 'https://apps.apple.com/gb/app/id6475038483' };
const page = (items) => `<script type="application/json" id="serialized-server-data">${JSON.stringify({
  data: [{ action: { page: 'versionHistory', pageData: { shelves: [{ items }] } } }]
})}</script>`;

test('reads nested store history, sorts versions and removes duplicates', () => {
  const old = { primarySubtitle: '1.0.14', secondarySubtitle: '2024-10-18', text: 'Earlier notes' };
  const current = { primarySubtitle: '2.0.0', secondarySubtitle: '2026-12-17', text: 'New release' };
  const result = extractPageVersionHistory(page([old, current, old, { text: 'Not a release' }]), app);
  assert.deepEqual(result.map((r) => r.version), ['2.0.0', '1.0.14']);
  assert.equal(result[1].notes, 'Earlier notes');
  assert.equal(result[0].appStoreUrl, app.fallbackStoreUrl);
});

test('normalises initial release and handles missing or invalid dates', () => {
  const result = extractPageVersionHistory(page([
    { primarySubtitle: '1.0', secondarySubtitle: 'invalid' },
    { primarySubtitle: '1.0.1' }
  ]), app);
  assert.equal(result.find((r) => r.version === '1.0').notes, 'Initial Release');
  assert.ok(result.every((r) => r.releaseDate === null));
});

test('returns an empty history when embedded store data is absent', () => {
  assert.deepEqual(extractPageVersionHistory('<html></html>', app), []);
  assert.deepEqual(extractPageVersionHistory(page([]), app), []);
});
