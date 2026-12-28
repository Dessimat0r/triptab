import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import RestorationNotice from '../components/restoration-notice';
import { setUiLanguage, translateUi } from '../lib/ui-language';

test('restoration provenance and limitations are localised without replacing actor names', context=>{
  context.after(()=>setUiLanguage('en'));
  const actor='Marta {date}';
  const warning='The original receipt photo is no longer available. Upload it again if you want to attach it to this restored expense.';
  for(const locale of ['es','fr','de'] as const){
    setUiLanguage(locale);
    for(const createdAt of ['2026-11-06T18:00:00Z','invalid']){
      const html=renderToStaticMarkup(createElement(RestorationNotice,{info:{actorName:actor,createdAt,adjustments:[warning]}}));
      assert.ok(html.includes(actor));
      assert.ok(html.includes(translateUi('Restoration source',locale)));
      assert.ok(html.includes(translateUi(warning,locale)));
      assert.doesNotMatch(html,/This snapshot was removed|original receipt photo is no longer available|Invalid Date/);
    }
  }
});
