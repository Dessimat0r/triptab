import { z } from 'zod';
import { canonicalJson } from './data-utils';
import type { DraftItem } from './model';
import { editReadingName, languageSchema, setPairedTranslation, type ReceiptLanguage } from './receipt-languages';

const output = z.discriminatedUnion('kind', [
  z.object({kind:z.literal('prior-reading')}).strict(),
  z.object({kind:z.literal('prior-pair')}).strict(),
  z.object({kind:z.literal('new'), value:z.string().min(1).max(200).refine(value=>!!value.trim())}).strict(),
]);
export const pairEditSchema = z.object({
  id:z.string().min(1).max(100), language:languageSchema,
  source:z.enum(['original','edited']), sourceLanguage:languageSchema.optional(),
  // Reverse refresh can explicitly establish the original language. The
  // same language is already in the pair, so only a boolean is necessary.
  establishLanguage:z.literal(true).optional(),
  output, typed:z.string().max(200).optional(),
}).strict();
export type PairEdit = z.infer<typeof pairEditSchema>;

/** Reconstruct a person-requested refresh from the real original line,
 * never from copied source/paired text or a local claim of provider provenance.
 * The reference choices avoid storing old OCR/translation strings again. */
export function restoreReceiptPair(before:DraftItem, edited:DraftItem, edit:PairEdit):DraftItem|null {
  if(before.id!==edit.id||edited.id!==edit.id||edit.source==='edited'&&edited.name===before.name)return null;
  const previous=before.translations?.[edit.language];
  const out=edit.output.kind==='new'?edit.output.value:edit.output.kind==='prior-reading'?previous?.text:previous?.pairedText;
  if(!out?.trim()||out.length>200)return null;
  if(edit.output.kind==='new'&&(out===previous?.text||out===previous?.pairedText))return null;
  if(edit.typed===out)return null;
  if(!before.nameLanguage&&edit.sourceLanguage&&!edit.establishLanguage)return null;
  if(edit.establishLanguage&&(!edit.sourceLanguage||before.nameLanguage===edit.sourceLanguage||
    before.nameLanguage!==undefined&&edited.name===before.name))return null;
  const name=edited.name;
  const source=edit.source==='original'?before.name:name;
  let next=setPairedTranslation({...edited,name:source,
    ...(edit.establishLanguage?{nameLanguage:edit.sourceLanguage}: {})},
    edit.language,out,edit.sourceLanguage,'user');
  if(edit.typed!==undefined)next=editReadingName(next,edit.language,edit.typed);
  return {...next,name};
}

/** The refresh action in ReceiptItemNames explicitly marks its result as
 * user-selected. Record the changed displayed output, not the old source or
 * AI evidence; accept a projection only when it reconstructs the exact pair. */
export function projectReceiptPair(before:DraftItem, item:DraftItem, language:ReceiptLanguage):PairEdit|null {
  const next=item.translations?.[language],previous=before.translations?.[language];
  if(!next||next.provenance!=='user'||!next.pairedText.trim())return null;
  const nameChanged=item.name!==before.name&&item.fieldSources?.name==='user';
  const edited=nameChanged?{...before,name:item.name,fieldSources:{...before.fieldSources,name:'user' as const}}:before;
  const out:PairEdit['output']=next.pairedText===previous?.text?{kind:'prior-reading'}
    :next.pairedText===previous?.pairedText?{kind:'prior-pair'}:{kind:'new',value:next.pairedText};
  const source=next.sourceText===before.name?'original':nameChanged&&next.sourceText===edited.name?'edited':null;
  if(!source)return null;
  const candidate:PairEdit={id:before.id,language,source,sourceLanguage:next.sourceLanguage,output:out,
    ...(before.nameLanguage!==item.nameLanguage&&item.nameLanguage===next.sourceLanguage&&item.nameLanguage?{establishLanguage:true}:{}),
    ...(next.text!==next.pairedText?{typed:next.text}:{})};
  const parsed=pairEditSchema.safeParse(candidate);
  if(!parsed.success)return null;
  const rebuilt=restoreReceiptPair(before,edited,parsed.data);
  return rebuilt&&rebuilt.nameLanguage===item.nameLanguage&&canonicalJson(rebuilt.translations?.[language])===canonicalJson(next)?parsed.data:null;
}
