import assert from 'node:assert/strict';
import test from 'node:test';
import { cellTest, columnKind } from './public/table-viewer.ts';

const cells = (...texts: string[]) => texts.map((text) => ({ text, empty: text === '' }));

test('expanded table columns are typed from every non-empty cell', () => {
  assert.equal(columnKind(cells('1,395', '42', '', '0.5')), 'number');
  assert.equal(columnKind(cells('1.86%', '0.03%')), 'number');
  assert.equal(columnKind(cells('Sep 10', 'Aug 25', '2026-10-01')), 'date');
  assert.equal(columnKind(cells('atlas-prod', '42')), 'text');
});

test('column filters match text, exact values, exclusions and comparisons', () => {
  function filter(...args: Parameters<typeof cellTest>) {
    const test = cellTest(...args);
    assert.ok(test);
    return test;
  }
  const cell = (text: string, key: string | number = text.toLowerCase()) => ({ text, key, empty: false });
  assert.equal(filter('start', 'text')(cell('startup only')), true);
  assert.equal(filter('=idle', 'text')(cell('idle time')), false);
  assert.equal(filter('!idle', 'text')(cell('daily')), true);
  assert.equal(filter('> 30', 'number')(cell('42', 42)), true);
  assert.equal(filter('<=1,000', 'number')(cell('1,395', 1395)), false);
  assert.equal(filter('>= Sep 1', 'date')(cell('Sep 10', Date.parse('Sep 10'))), true);
  assert.equal(cellTest('>', 'number'), null, 'an operator alone filters nothing yet');
  assert.equal(cellTest('  ', 'text'), null);
});

test("table sizes accept fit and window percentages only", async () => {
  const { validTableSize } = await import("./public/table-size.ts");
  for (const mode of ["fit", "50x50", "67x67", "100x100", "5x100"]) assert.equal(validTableSize(mode), true, mode);
  for (const mode of ["", "full", "0x50", "101x50", "50x", "50x50x", null]) assert.equal(validTableSize(mode), false, String(mode));
});
