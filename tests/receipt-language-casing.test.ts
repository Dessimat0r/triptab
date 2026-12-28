import assert from 'node:assert/strict';
import test from 'node:test';
import { setUiLanguage, t } from '../lib/ui-language';
import { displayLanguageName, inlineLanguageName } from '../lib/receipt-languages';

test('inline receipt language names have correct sentence casing on both Intl implementations', context=>{
  context.after(()=>setUiLanguage('en'));
  const original=Intl.DisplayNames.prototype.of;
  // WebKit returns a title-cased Spanish name for the same code that
  // Chromium returns lower-cased. Standalone labels retain either spelling.
  context.mock.method(Intl.DisplayNames.prototype,'of',function(this:Intl.DisplayNames,code:string){
    if(code==='en')return this.resolvedOptions().locale.startsWith('es')?'Inglés':this.resolvedOptions().locale.startsWith('fr')?'Anglais':'Englisch';
    return original.call(this,code);
  });
  for(const [locale,standalone,inline,expected] of [
    ['es','Inglés','inglés','Traducir el nombre que falta al inglés'],
    ['fr','Anglais','anglais','Traduire le nom manquant en anglais'],
    ['de','Englisch','Englisch','Fehlenden Namen ins Englisch übersetzen'],
  ] as const){
    setUiLanguage(locale);
    assert.equal(displayLanguageName('en'),standalone);
    assert.equal(inlineLanguageName('en'),inline);
    assert.equal(t('Translate missing name to {language}',{language:inlineLanguageName('en')}),expected);
  }
  setUiLanguage('en');assert.equal(inlineLanguageName('en'),'English');
});
