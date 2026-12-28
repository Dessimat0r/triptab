import { expect, test } from '@playwright/test';

test('adding items to an unread receipt keeps the item editor open and focuses the new row', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const draft = { id: 'waiting-receipt', receiptId: 'photo', title: 'Unread receipt', date: '2026-10-08',
    time: '12:00', timezone: 'Europe/London', currency: 'GBP', payer: 'alice', source: 'ai', status: 'waiting', tax: 0, tip: 0, discount: 0, items: [] };
  const trip = { id: 'receipt-trip', ownerId: 'owner', name: 'Test holiday', currency: 'GBP',
    members: [{ id: 'alice', name: 'Alice', userId: 'owner' }], expenses: [], payments: [], drafts: [draft] };
  await page.route('**/api/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/ledger') return route.fulfill({ json: { data: { trips: [trip] }, revision: 1 }, headers: { 'X-TripTab-Account': 'owner' } });
    if (pathname === '/api/profile') return route.fulfill({ json: { id: 'owner', email: 'alice@example.invalid', displayName: 'Alice', authMethod: 'password' } });
    if (pathname === '/api/receipt/ai-status') return route.fulfill({ json: { configured: false, connected: false, eligible: false } });
    if (pathname === '/api/receipt') return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ json: { items: [], events: [] } });
  });
  await page.goto('/expenses?receiptDraft=waiting-receipt&receiptTrip=receipt-trip');
  await expect(page.locator('.editor')).toBeVisible();
  const adding = page.getByRole('button', { name: 'Add item', exact: true });
  await adding.click();
  const first = page.getByRole('textbox', { name: 'Item 1 name', exact: true });
  await expect(first).toBeFocused();
  await first.fill('Bread');
  await adding.click();
  await expect(page.getByRole('textbox', { name: 'Item 2 name', exact: true })).toBeFocused();
  await expect(first).toHaveValue('Bread');
  await expect(adding).toBeVisible();
});

for(const recognised of [false,true])test(`purchase details typed while waiting survive reload ${recognised?'after':'before'} recognition`,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const original={id:'waiting-personal',receiptId:'photo',title:'Unread receipt',date:'2026-10-08',time:'12:00',timezone:'Europe/London',
    currency:'GBP',payer:'alice',source:'ai',status:'waiting',tax:0,tip:0,discount:0,items:[] as {id:string;name:string;amount:number;members:string[]}[]};
  let draft={...original},revision=1,posts=0;
  const trip={id:'waiting-trip',ownerId:'owner',name:'Test holiday',currency:'GBP',members:[{id:'alice',name:'Alice',userId:'owner'}],expenses:[],payments:[]};
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    if(path==='/api/ledger'){
      if(route.request().method()==='POST')posts++;
      return route.fulfill({json:{data:{trips:[{...trip,drafts:[draft]}]},revision},headers:{'X-TripTab-Account':'owner'}});
    }
    if(path==='/api/profile')return route.fulfill({json:{id:'owner',email:'alice@example.invalid',displayName:'Alice',authMethod:'password'}});
    if(path==='/api/receipt/ai-status')return route.fulfill({json:{configured:false,connected:false,eligible:false}});
    if(path==='/api/receipt')return route.fulfill({status:404,body:''});
    if(path==='/api/trip-language')return route.fulfill({json:{accountId:'owner',tripId:trip.id,revision:1,preferences:{readingLanguage:'en',primaryVersion:'reading',itemVersions:{}}}});
    return route.fulfill({json:{items:[],events:[]}});
  });
  const path='/expenses?receiptDraft=waiting-personal&receiptTrip=waiting-trip';
  await page.goto(path);
  const name=page.getByRole('textbox',{name:'Expense name',exact:true});
  await expect(name).toHaveValue('Unread receipt');
  await name.fill('Typed café before recognition');
  await expect.poll(()=>page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const op=indexedDB.open('triptab-manual-recovery',1);op.onsuccess=()=>resolve(op.result);op.onerror=()=>reject(op.error);});
    try{return await new Promise<unknown>((resolve,reject)=>{
      const request=db.transaction('drafts').objectStore('drafts').get('triptab:unsaved-entry:typed:v1:'+JSON.stringify(['owner','waiting-trip','receipt','waiting-personal']));
      request.onsuccess=()=>resolve(request.result?.draft?.entry);request.onerror=()=>reject(request.error);
    });}finally{db.close();}
  })).toMatchObject({version:17,personal:{title:'Typed café before recognition'}});
  if(recognised){
    draft={...original,status:'review',title:'Recognised shop',items:[{id:'scanned',name:'Coffee',amount:765,members:['alice']}]} as typeof draft;
    revision++;
  }
  await page.goto(path);
  await expect(name).toHaveValue(recognised?'Recognised shop':'Unread receipt');
  const recovery=page.locator('.saved-expense-recovery').filter({hasText:recognised?'Saved purchase details from before this receipt was read':'Unsaved purchase details entered before recognition'});
  await expect(recovery).toBeVisible();
  await recovery.getByRole('button',{name:'Resume',exact:true}).click();
  await expect(name).toHaveValue('Typed café before recognition');
  if(recognised){
    await expect(page.getByRole('textbox',{name:'Item 1 name',exact:true})).toHaveValue('Coffee');
    await expect(page.getByRole('textbox',{name:'Amount',exact:true})).toHaveValue('7.65');
    await expect(page.getByRole('button',{name:'Save expense',exact:true})).toBeDisabled();
  }
  expect(posts).toBe(0);
});

for(const withAdjustment of [false,true])for(const recognised of [false,true])test(`manual receipt lines and unfinished amounts ${withAdjustment?'with applied and unfinished adjustments ':''}are recoverable ${recognised?'after a changed proposal is offered for comparison':'while the receipt remains unread'}`,async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const original={id:'waiting-manual',receiptId:'photo',title:'Unread receipt',date:'2026-10-08',time:'12:00',timezone:'Europe/London',
    currency:'GBP',payer:'alice',source:'ai',status:'waiting',tax:0,tip:0,discount:0,items:[] as {id:string;name:string;amount:number;members:string[]}[]};
  let draft={...original},revision=1,posts=0;
  const trip={id:'waiting-manual-trip',ownerId:'owner',name:'Test holiday',currency:'GBP',members:[{id:'alice',name:'Alice',userId:'owner'},{id:'bob',name:'Bob'}],expenses:[],payments:[]};
  await page.route('**/api/**',route=>{
    const pathname=new URL(route.request().url()).pathname;
    if(pathname==='/api/ledger'){
      if(route.request().method()==='POST')posts++;
      return route.fulfill({json:{data:{trips:[{...trip,drafts:[draft]}]},revision},headers:{'X-TripTab-Account':'owner'}});
    }
    if(pathname==='/api/profile')return route.fulfill({json:{id:'owner',email:'alice@example.invalid',displayName:'Alice',authMethod:'password'}});
    if(pathname==='/api/receipt/ai-status')return route.fulfill({json:{configured:false,connected:false,eligible:false}});
    if(pathname==='/api/receipt')return route.fulfill({status:404,body:''});
    if(pathname==='/api/trip-language')return route.fulfill({json:{accountId:'owner',tripId:trip.id,revision:1,preferences:{readingLanguage:'en',primaryVersion:'reading',itemVersions:{}}}});
    return route.fulfill({json:{items:[],events:[]}});
  });
  const path='/expenses?receiptDraft=waiting-manual&receiptTrip=waiting-manual-trip';
  await page.goto(path);
  await page.getByRole('textbox',{name:'Expense name',exact:true}).fill('My manual receipt');
  await page.getByRole('button',{name:'Add item',exact:true}).click();
  const name=page.getByRole('textbox',{name:'Item 1 name',exact:true});
  const amount=page.getByRole('textbox',{name:'Item 1 total',exact:true}).or(page.getByRole('textbox',{name:'Amount',exact:true}));
  await name.fill('Earlier bread');
  await amount.fill('12.50');
  if(withAdjustment){
    await page.getByRole('button',{name:'Add discount',exact:true}).click();
    const form=page.locator('.adjustment-form');
    await form.getByRole('textbox',{name:'Label (optional)'}).fill('Earlier voucher');
    await form.getByRole('textbox',{name:'Discount amount',exact:true}).fill('2.25');
    await form.getByRole('radio',{name:'Whole receipt',exact:true}).check();
    await form.getByRole('button',{name:'Add',exact:true}).click();
    await expect(page.locator('.adjustment-list')).toContainText('Earlier voucher');
    await page.getByRole('button',{name:'Add charge',exact:true}).click();
    await form.getByRole('textbox',{name:'Label (optional)'}).fill('Unfinished service');
    await form.getByRole('textbox',{name:'Charge amount',exact:true}).fill('1.');
  }
  await amount.fill('1000001');
  const saved=()=>page.evaluate(async()=>{
    const db=await new Promise<IDBDatabase>((resolve,reject)=>{const op=indexedDB.open('triptab-manual-recovery',1);op.onsuccess=()=>resolve(op.result);op.onerror=()=>reject(op.error);});
    try{return await new Promise<unknown>((resolve,reject)=>{
      const request=db.transaction('drafts').objectStore('drafts').get('triptab:unsaved-entry:typed:v1:'+JSON.stringify(['owner','waiting-manual-trip','receipt','waiting-manual']));
      request.onsuccess=()=>resolve(request.result?.draft?.entry);request.onerror=()=>reject(request.error);
    });}finally{db.close();}
  });
  await expect.poll(async()=>{
    const row=await saved() as {version?:number;manual?:{fields:{money?:{unfinished?:Record<string,string>};text?:{names?:{name:string}[]}}}}|undefined;
    return {version:row?.version,name:row?.manual?.fields.text?.names?.[0]?.name,raw:Object.values(row?.manual?.fields.money?.unfinished??{})};
  }).toEqual({version:withAdjustment?19:18,name:'Earlier bread',raw:['1000001']});
  const old=await saved();
  if(recognised){
    draft={...original,status:'review',title:'Recognised shop',items:[{id:'scan-line',name:'Coffee',amount:765,members:['alice','bob']}]} as typeof draft;
    revision++;
  }
  await page.goto(path);
  if(!recognised){
    const recovery=page.locator('.saved-expense-recovery').filter({hasText:'Unsaved manual receipt items, amounts and shares from before recognition'});
    await expect(recovery).toBeVisible();
    await recovery.getByRole('button',{name:'Resume',exact:true}).click();
    await expect(name).toHaveValue('Earlier bread');await expect(amount).toHaveValue('1000001');
    await expect(page.getByRole('textbox',{name:'Expense name',exact:true})).toHaveValue('My manual receipt');
    if(withAdjustment){
      await expect(page.locator('.adjustment-list')).toContainText('Earlier voucher');
      await expect(page.locator('.adjustment-form').getByRole('textbox',{name:'Charge amount',exact:true})).toHaveValue('1.');
      await expect(page.locator('.adjustment-form').getByRole('textbox',{name:'Label (optional)'})).toHaveValue('Unfinished service');
    }
    await expect(page.getByRole('button',{name:'Save expense',exact:true})).toBeDisabled();
  }else{
    await expect(name).toHaveValue('Coffee');await expect(amount).toHaveValue('7.65');
    const review=page.getByRole('button',{name:'Review earlier manual entries',exact:true});
    await expect(review).toBeVisible();
    await expect(page.getByRole('button',{name:'Save expense',exact:true})).toBeDisabled();
    await review.click();
    const prior=page.getByRole('region',{name:'Earlier manual receipt values'});
    await expect(prior).toContainText('Earlier bread');await expect(prior).toContainText('1000001');await expect(prior).toContainText('£12.50');
    await expect(prior).toContainText('My manual receipt');await expect(name).toHaveValue('Coffee');await expect(amount).toHaveValue('7.65');
    if(withAdjustment){
      await expect(prior).toContainText('Earlier voucher');await expect(prior).toContainText('£2.25');
      await expect(prior).toContainText('Unfinished service');await expect(prior).toContainText('1.');
      await expect(page.locator('.adjustment-list')).not.toContainText('Earlier voucher');
    }
    expect(await saved()).toEqual(old);
    await page.getByRole('button',{name:'Discard earlier edits',exact:true}).click();
    const confirmation=page.getByRole('dialog',{name:'Discard saved draft?'});
    await confirmation.getByRole('button',{name:'Cancel',exact:true}).click();
    await expect(prior).toBeVisible();expect(await saved()).toEqual(old);
    await page.getByRole('button',{name:'Discard earlier edits',exact:true}).click();
    await confirmation.getByRole('button',{name:'Discard draft',exact:true}).click();
    await expect(prior).toHaveCount(0);
    await expect(name).toHaveValue('Coffee');await expect(amount).toHaveValue('7.65');
  }
  expect(posts).toBe(0);
});
