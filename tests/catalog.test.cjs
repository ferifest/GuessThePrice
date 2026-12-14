const assert = require('node:assert/strict');
const test = require('node:test');
const cat = require('../catalog');
const original = require('../data/listings.json');
const make = (id, fields) => ({ id, country:'Georgia', region:'Adjara', city:'Batumi', title:id, source:'Editorial test', sourceUrl:`https://example.test/item/${id}`, kind:'apartment', images:[], currency:'USD', price:25000, ...fields });

test('catalog shape, unique IDs and geography are internally consistent', () => {
  const rows = cat.normalize(original);
  assert.equal(new Set(original.map(row => row.id)).size, original.length);
  assert.equal(rows.length, original.filter(row => row.status !== 'unavailable' && !row.duplicateOf).length);
  assert.equal(cat.options(rows,'country').reduce((sum, option) => sum + option.count,0), rows.length);
  assert.equal(cat.options(rows,'city').find(option => option.name === 'Москва').count, 0);
});
test('duplicates by URL, ID and editorial alias count once; unavailable excluded', () => {
  const a = make('a', { lastChecked:'2026-01-01' });
  const b = make('b', { sourceUrl:a.sourceUrl + '?utm_medium=test#foo', images:['https://example.test/photo'] });
  const c = make('c', { duplicateOf:'b' });
  assert.deepEqual(cat.normalize([a,b,c,make('a'),make('d', { status:'unavailable' })]).map(row => row.id), ['a']);
  assert.equal(cat.normalize([a,{ ...b,lastChecked:'2026-01-02',status:'unavailable' }]).length, 0);
});
test('zero alternatives, nested city and district, and photos filter', () => {
  const rows = cat.normalize([make('a',{district:'Химшиашвили · улица А',images:['https://example.test/photo']}),make('b',{city:'Тбилиси',region:'Тбилиси'}),make('c',{country:'Россия',city:'Москва',kind:'house'})]);
  const base = cat.base(rows,{kind:'apartment',photosOnly:true});
  assert.equal(cat.options(base,'country').find(option => option.name==='Россия').count,0);
  assert.deepEqual(cat.selection(rows,{country:'грузия', city:'батуми', district:'химшиашвили'}).map(row=>row.id),['a']);
  assert.deepEqual(cat.selection(rows,{country:'грузия', city:'тбилиси', district:'не указано'}).map(row=>row.id),['b']);
});
test('compare avoids ties and mixed currencies; no repeated mystery objects', () => {
  const rows = cat.normalize([make('a'),make('b'),make('c',{price:50000}),make('d',{currency:'RUB',price:1500000}),make('e',{currency:'GEL'})]);
  const deck = cat.deck(rows,'compare',()=>.123);
  assert.equal(deck.length,3);
  assert.equal(new Set(deck.map(round=>round.item.id)).size, deck.length);
  deck.forEach(({item,reference})=>{ assert.equal(item.currency,reference.currency); assert.notEqual(item.price,reference.price); });
  assert.equal(cat.deck([rows[0]],'guess').length,1);
});
test('rejects invalid currency, price, date and links; allows missing characteristics', () => {
  for (const fields of [{currency:'EUR'},{price:-1},{sourceUrl:'javascript:void(0)'},{images:['file:///tmp/test']},{lastChecked:'2026-02-31'}]) assert.throws(() => cat.normalize([make('a',fields)]));
  assert.equal(cat.normalize([make('a',{area:null})]).length,1);
});
