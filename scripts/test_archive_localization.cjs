const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../assets/app.js'), 'utf8');
const start = source.indexOf('  // Englischer Shop:');
const end = source.indexOf('  var I18N =', start);
assert.ok(start >= 0 && end > start, 'archive localization block must be present');
const localization = source.slice(start, end);

function archive(lang, rows) {
  const context = { LANG: lang, ITEMS: JSON.parse(JSON.stringify(rows)) };
  vm.runInNewContext(localization, context);
  return context;
}

const row = {
  title: 'Prada Jacke Damen Schwarz', title_en: 'Prada Jacket Women Black',
  title_fr: 'Prada veste femme noire', color: 'Schwarz, Weiß',
  color_en: 'Black, White', color_fr: 'noir, blanc'
};

test('French archive cards/cart/modes receive maintained French titles and color labels', () => {
  const app = archive('fr', [row]);
  assert.equal(app.ITEMS[0].title, 'Prada veste femme noire');
  assert.equal(app.trColor('Schwarz, Weiß'), 'noir, blanc');
  assert.equal(app.ITEMS[0].color, 'Schwarz, Weiß', 'filter identity remains stable');
});

test('English and German behavior remains consistent', () => {
  const english = archive('en', [row]);
  assert.equal(english.ITEMS[0].title, row.title_en);
  assert.equal(english.trColor(row.color), row.color_en);
  const german = archive('de', [row]);
  assert.equal(german.ITEMS[0].title, row.title);
  assert.equal(german.trColor(row.color), row.color);
});

test('missing or mismatched translations preserve data without assigning the wrong color', () => {
  const app = archive('fr', [{ title: 'Archive item', color: 'Schwarz, Weiß', color_fr: 'noir' }]);
  assert.equal(app.ITEMS[0].title, 'Archive item');
  assert.equal(app.trColor('Schwarz, Weiß'), 'Schwarz, Weiß');
  assert.equal(app.trColor(''), '');
});

// Suche "Größe 38": das Suchfeld verspricht sie, gefunden wurde nichts (Bericht 06, 25.12.2026).
const suchStart = source.indexOf('  function normalizeText(s)');
const suchEnde = source.indexOf('  // ---- Search + sort ----', suchStart);
assert.ok(suchStart >= 0 && suchEnde > suchStart, 'search block must be present');
const suche = vm.createContext({});
vm.runInContext(source.slice(suchStart, suchEnde), suche);
function trifft(it, eingabe) {
  const g = suche.groesseAusSuche(suche.normalizeText(eingabe.trim()));
  const hay = [it.title, it.size, it.size_normalized].map(suche.normalizeText).join(' ');
  return (!g.wert || suche.passtZurGroesse(it, g.wert)) && (!g.rest || suche.queryMatchesHay(hay, g.rest));
}

test('size words in the search match the size itself, not single letters', () => {
  const jackeM = { title: 'Prada Jacke Damen Schwarz', size: 'M / 38 / 10', size_normalized: 'M' };
  const jackeL = { title: 'Prada Jacke Damen Creme', size: 'IT 46', size_normalized: 'IT 46' };
  const schuh = { title: 'Dior Stiefel Damen', size: 'EU 41 1/3', size_normalized: 'EU 41' };
  for (const q of ['Größe 38', 'groesse m', 'jacke größe m', 'size 38', 'taille m', 'gr. 38 jacke', 'Gr 38']) {
    assert.equal(trifft(jackeM, q), true, q);
    assert.equal(trifft(jackeL, q), false, q);
  }
  assert.equal(trifft(jackeL, 'größe it 46'), true);
  assert.equal(trifft(jackeL, 'größe eu 46'), false);
  assert.equal(trifft(schuh, 'stiefel size 41'), true);
  assert.equal(trifft(jackeM, 'jacke größe'), true, 'noch nicht zu Ende getippt');
  assert.equal(trifft({ title: 'Tasche', size: 'One Size', size_normalized: 'One Size' }, 'one size'), true);
  assert.equal(trifft(jackeM, 'prada 38'), true, 'Suche ohne das Wort Größe bleibt wie bisher');
});
