import test from 'node:test';
import assert from 'node:assert/strict';
import { fixTypo } from '../src/ui/typos.js';

test('fixes clear typos and leaves slang, names and emotes alone', () => {
  for (const [a, b] of [['teh', 'the'], ['Teh', 'The'], ['dont', "don't"], ['i', 'I'], ['im', "I'm"], ['Im', "I'm"], ['alot', 'a lot']]) assert.equal(fixTypo(a), b);
  for (const w of ['the', 'TEH', 'tEh', 'I', "I'm", 'ngl', 'tbh', 'bro', 'pog', 'KEKW', 'wont', 'cant', 'ill', 'were', 'its', 'well', 'hell', 'gg', 'LULW', 'constructor', '', 'lets', 'fax', 'goated', 'finna', 'steezo', 'IM', 'IVE']) assert.equal(fixTypo(w), null, w);
});
