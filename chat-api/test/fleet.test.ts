import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fleetSummary, loadFleet, searchYachts, formatYacht } from '../lib/fleet.ts';

describe('fleet', () => {
  it('loads the slim catalog (excludes price-on-request yachts)', () => {
    const fleet = loadFleet();
    // The slim catalog in chat-api/data/fleet.json excludes yachts without prices
    // The 2 event yachts (Price on request) are in data.json but not in the slim catalog
    assert.equal(fleet.length, 273);
    assert.ok(fleet.every((y) => y.prices && Object.keys(y.prices).length));
  });

  it('filters Miami Beach yachts around 40 ft', () => {
    const found = searchYachts({ area: 'Miami Beach', minSize: 35, maxSize: 45, limit: 6 });
    assert.ok(found.length >= 1);
    assert.ok(found.every((y) => y.area === 'Miami Beach'));
    assert.ok(found.every((y) => y.size >= 35 && y.size <= 45));
  });

  it('filters by listed 4h price', () => {
    const found = searchYachts({ maxPrice: 800, duration: '4h', limit: 8 });
    assert.ok(found.length >= 1);
    assert.ok(found.every((y) => y.prices['4h'] <= 800));
  });

  it('requires jacuzzi when asked', () => {
    const found = searchYachts({ jacuzzi: true, limit: 8 });
    assert.ok(found.length >= 1);
    assert.ok(found.every((y) => y.jacuzzi));
  });

  it('filters by minimum guest capacity and excludes undersized boats', () => {
    const found = searchYachts({ guests: 25, limit: 8 });
    assert.ok(found.length >= 1);
    assert.ok(found.every((y) => y.capacity != null && y.capacity >= 25));
    const small = searchYachts({ guests: 7, maxSize: 30, limit: 8 });
    assert.ok(small.every((y) => y.capacity != null && y.capacity >= 7));
  });

  it('summarizes the fleet without inventing counts', () => {
    const summary = fleetSummary();
    // Slim catalog has 273 yachts (excluding 2 price-on-request event yachts)
    assert.match(summary, /273 listed vessels/);
    assert.match(summary, /21–124 ft/);
    assert.match(summary, /71 ft\+/);
  });

  it('searchYachts returns only yachts with prices', () => {
    const found = searchYachts({ minSize: 100, limit: 8 });
    // All returned yachts should have prices
    assert.ok(found.every((y) => y.prices && Object.keys(y.prices).length > 0));
  });
});
