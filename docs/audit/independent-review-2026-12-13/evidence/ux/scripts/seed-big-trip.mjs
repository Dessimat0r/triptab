// Seeds REAL local data through the public ledger API (no mocked responses) for the UX sweep.
// Owner account + 4 holidays: big GBP trip (8 travellers, 46 expenses, JPY/EUR/GBP, 45-line receipt,
// payments, drafts), Porto (EUR, for cross-holiday checks), Hokkaido (JPY settlement), stress (near-cap amounts).
import { register, getLedger, postLedger, uid } from '../../scripts/api.mjs';
import { SCRATCH } from './lib.mjs';
import fs from 'node:fs';

const stamp = Date.now();
const owner = await register('Alexandra Montgomery-Fitzwilliam', `ux-big-owner-${stamp}@example.test`);
const M = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8'].map(k => `${k}-${stamp}`);
const names = ['Alexandra Montgomery-Fitzwilliam', 'Bartholomew Okonkwo-Lindqvist', 'Chiara Esposito-Vandenberghe',
  'Dmitri Alexandrovich Volkonsky-Romanov', 'Eleanor Featherstonehaugh-Cholmondeley', 'François-Xavier de la Rochefoucauld',
  'Guðrún Sigurðardóttir', 'Hiroshi Takahashi-Nakamura'];
const members = M.map((id, i) => ({ id, name: names[i] }));
const pick = (...idx) => idx.map(i => M[i]);
let n = 0;
const ex = (o) => {
  n++;
  const id = `e${n}-${stamp}`;
  const items = o.items || [{ id: `${id}-i1`, name: o.title, amount: o.amount, members: o.members || M }];
  return {
    id, title: o.title, date: o.date, time: o.time || '12:00', timezone: o.tz || (o.currency === 'JPY' ? 'Asia/Tokyo' : o.currency === 'EUR' ? 'Europe/Rome' : 'Europe/London'),
    currency: o.currency || 'GBP', payer: o.payer || M[0], items, tax: o.tax || 0, tip: o.tip || 0, discount: o.discount || 0,
    ...(o.fx ? { fx: o.fx } : {}), ...(o.bankAmount ? { bankAmount: o.bankAmount } : {}), ...(o.icon ? { icon: o.icon } : {}),
    ...(o.percentages ? { percentages: o.percentages } : {}), ...(o.adjustments ? { adjustments: o.adjustments } : {}),
  };
};
const jpyManual = { rate: 0.0052, asOf: '2026-10-10', source: 'manual' };
const jpyRef = { rate: 0.00518, asOf: '2026-10-12', source: 'reference' };
const eurRef = { rate: 0.8571, asOf: '2026-10-20', source: 'reference' };
const expenses = [
  ex({ title: 'Heathrow Express return tickets for the whole group (booked online, off-peak)', amount: 29600, date: '2026-10-10', time: '06:40' }),
  ex({ title: 'Annual multi-trip travel insurance top-up for winter sports cover', amount: 48712, date: '2026-10-09', payer: M[1] }),
  ex({ title: 'Ryokan Hiiragiya — two nights, kaiseki dinner and breakfast included', currency: 'JPY', amount: 28600000, date: '2026-10-11', fx: jpyManual, bankAmount: 151234, payer: M[0] }),
  ex({ title: 'Shinkansen Nozomi Tokyo → Kyoto reserved seats (Green Car upgrade)', currency: 'JPY', amount: 11336000, date: '2026-10-11', time: '09:12', fx: jpyRef, payer: M[2] }),
  ex({ title: 'Nishiki Market tasting walk with sake pairing and pickled vegetables', currency: 'JPY', amount: 4860000, date: '2026-10-12', fx: jpyRef, payer: M[3] }),
  ex({ title: 'Fushimi Inari early-morning guided hike, private guide and tea stop', currency: 'JPY', amount: 3600000, date: '2026-10-12', time: '05:45', fx: jpyManual, payer: M[4] }),
  ex({ title: 'Kimono rental for four (Chiara, Eleanor, Guðrún, Hiroshi) incl. hair styling', currency: 'JPY', amount: 6480000, date: '2026-10-13', fx: jpyRef, payer: M[6], members: pick(2, 4, 6, 7) }),
  ex({ title: 'Arashiyama bamboo grove rickshaw ride and Tenryū-ji temple entry', currency: 'JPY', amount: 2400000, date: '2026-10-13', fx: jpyRef, payer: M[7] }),
  ex({ title: 'Dinner at Gion Karyo — seasonal omakase with matched wine flight', currency: 'JPY', amount: 19840000, date: '2026-10-13', time: '19:30', fx: jpyManual, bankAmount: 104350, payer: M[1] }),
  ex({ title: 'Osaka Amazing Pass (2 days) and Universal Studios Express Pass 7', currency: 'JPY', amount: 15920000, date: '2026-10-14', fx: jpyRef, payer: M[5] }),
  ex({ title: 'Dōtonbori street food crawl: takoyaki, kushikatsu, okonomiyaki', currency: 'JPY', amount: 1876000, date: '2026-10-14', time: '21:10', fx: jpyRef, payer: M[2] }),
  ex({ title: 'Taxi from Namba to Shin-Osaka at 01:30 after missing the last train', currency: 'JPY', amount: 768000, date: '2026-10-15', time: '01:30', fx: jpyRef, payer: M[3], members: pick(0, 1, 3) }),
  ex({ title: 'Pocket Wi-Fi rental for the whole fortnight, collected at Kansai', currency: 'JPY', amount: 1650000, date: '2026-10-11', fx: jpyRef, payer: M[7] }),
  ex({ title: 'Nara day trip: deer crackers, Tōdai-ji entry, and lunch at Kamameshi Shizuka', currency: 'JPY', amount: 2984000, date: '2026-10-15', fx: jpyRef, payer: M[4] }),
  ex({ title: 'Laundry, coin lockers and assorted konbini snacks (pooled cash)', currency: 'JPY', amount: 586000, date: '2026-10-16', fx: jpyRef, payer: M[6] }),
  ex({ title: 'Flights KIX → MXP via Helsinki, eight passengers, checked bags', amount: 692840, date: '2026-10-17', payer: M[0] }),
  ex({ title: 'Villa Cipressi apartment, Varenna — five nights, cleaning fee and tourist tax', currency: 'EUR', amount: 418500, date: '2026-10-18', fx: eurRef, bankAmount: 361789, payer: M[5] }),
  ex({ title: 'Lake Como ferry day passes (Varenna, Bellagio, Menaggio) for everyone', currency: 'EUR', amount: 16800, date: '2026-10-18', fx: eurRef, payer: M[2] }),
  ex({ title: 'Private boat hire with skipper around Bellagio and Villa del Balbianello', currency: 'EUR', amount: 98000, date: '2026-10-19', fx: eurRef, payer: M[1], tip: 5000 }),
  ex({ title: 'Lunch at Trattoria La Punta — risotto al pesce persico and lake views', currency: 'EUR', amount: 31450, date: '2026-10-19', fx: eurRef, payer: M[4], tip: 3000 }),
  ex({ title: 'Groceries at Carrefour Express for apartment breakfasts and aperitivo', currency: 'EUR', amount: 14237, date: '2026-10-18', fx: eurRef, payer: M[6] }),
  ex({ title: 'Villa Carlotta gardens entry and audio guide (students discounted)', currency: 'EUR', amount: 12400, date: '2026-10-20', fx: eurRef, payer: M[7] }),
  ex({ title: 'Dinner at Il Gabbiano — birthday celebration for François-Xavier', currency: 'EUR', amount: 62800, date: '2026-10-20', time: '20:15', fx: eurRef, payer: M[0], members: pick(0, 1, 2, 3, 4, 6, 7) }),
  ex({ title: 'Train Varenna → Milano Centrale and Malpensa Express, eight tickets', currency: 'EUR', amount: 15360, date: '2026-10-22', fx: eurRef, payer: M[3] }),
  ex({ title: 'Duty-free gift: shared bottle of Yamazaki 12 for the house-sitter', amount: 11999, date: '2026-10-23', payer: M[5], members: pick(0, 5) }),
  ex({ title: 'Airport parking at Heathrow Terminal 5 (two cars, fourteen days)', amount: 38400, date: '2026-10-24', payer: M[1], members: pick(0, 1, 2, 3) }),
  ex({ title: 'Teamlab Borderless tickets and Shibuya Sky sunset slot', currency: 'JPY', amount: 4720000, date: '2026-10-16', fx: jpyRef, payer: M[0] }),
  ex({ title: 'Matcha workshop in Uji with Byōdō-in entry and green-tea soba lunch', currency: 'JPY', amount: 3920000, date: '2026-10-12', fx: jpyRef, payer: M[1] }),
  ex({ title: 'Sumo morning practice viewing (asa-geiko) with interpreter', currency: 'JPY', amount: 4400000, date: '2026-10-16', fx: jpyManual, payer: M[2] }),
  ex({ title: 'Izakaya night in Pontochō — many small plates and too much highball', currency: 'JPY', amount: 3412000, date: '2026-10-12', time: '22:40', fx: jpyRef, payer: M[3] }),
  ex({ title: 'Breakfast pastries and espresso at Pasticceria Bellagio', currency: 'EUR', amount: 4320, date: '2026-10-21', fx: eurRef, payer: M[4] }),
  ex({ title: 'Kayak rental at Lierna beach (half day, four doubles)', currency: 'EUR', amount: 24000, date: '2026-10-21', fx: eurRef, payer: M[5] }),
  ex({ title: 'Aperitivo at Bar Il Molo: spritzes, olives, crisps', currency: 'EUR', amount: 7650, date: '2026-10-21', time: '18:30', fx: eurRef, payer: M[6] }),
  ex({ title: 'Cooking class: fresh pasta and tiramisù at Cascina Respaù', currency: 'EUR', amount: 72000, date: '2026-10-22', fx: eurRef, payer: M[7] }),
  ex({ title: 'Pharmacy: blister plasters, sun cream and antihistamines', currency: 'EUR', amount: 3895, date: '2026-10-19', fx: eurRef, payer: M[2], members: pick(2, 4) }),
  ex({ title: 'Bento boxes for the shinkansen and onigiri supplies', currency: 'JPY', amount: 1104000, date: '2026-10-11', fx: jpyRef, payer: M[4] }),
  ex({ title: 'Osaka Castle museum and Umeda Sky Building observatory', currency: 'JPY', amount: 2080000, date: '2026-10-15', fx: jpyRef, payer: M[5] }),
  ex({ title: 'Karaoke booth at Big Echo Shinsaibashi (3 hours, free drinks plan)', currency: 'JPY', amount: 2296000, date: '2026-10-15', time: '23:00', fx: jpyRef, payer: M[6] }),
  ex({ title: 'Luggage forwarding (takkyubin) Kyoto → Osaka, eight suitcases', currency: 'JPY', amount: 1592000, date: '2026-10-14', fx: jpyRef, payer: M[7] }),
  ex({ title: 'Hotel Granvia Osaka — three nights, four twin rooms', currency: 'JPY', amount: 39600000, date: '2026-10-14', fx: jpyManual, bankAmount: 209876, payer: M[2] }),
  ex({ title: 'Coffee at % Arabica Higashiyama (the famous queue)', currency: 'JPY', amount: 528000, date: '2026-10-13', time: '08:05', fx: jpyRef, payer: M[1] }),
  ex({ title: 'Sunset gondola Bellagio–Villa Serbelloni gardens tour', currency: 'EUR', amount: 28000, date: '2026-10-20', fx: eurRef, payer: M[3] }),
  ex({ title: 'Gelato round (twice, it was hot)', currency: 'EUR', amount: 3600, date: '2026-10-21', fx: eurRef, payer: M[1] }),
  ex({ title: 'Uber from Malpensa hotel to terminal at dawn', currency: 'EUR', amount: 8900, date: '2026-10-23', time: '04:50', fx: eurRef, payer: M[6], members: pick(5, 6, 7) }),
];
// Item-level units and percentages (realistic: a bottle split by glasses; a room split unevenly)
expenses.push(ex({ title: 'Wine shop: three bottles of Valtellina Superiore shared by glasses', currency: 'EUR', date: '2026-10-21', fx: eurRef, payer: M[0], items: [
  { id: `u1-${stamp}`, name: 'Valtellina Superiore 2019 (3 bottles, 18 glasses)', amount: 8700, members: pick(0, 1, 3, 5), units: { total: 18, label: 'glass', allocations: { [M[0]]: 6, [M[1]]: 4, [M[3]]: 5, [M[5]]: 3 } } },
  { id: `u2-${stamp}`, name: 'Grissini and cheese board', amount: 2400, members: pick(0, 1, 3, 5), percentages: { [M[0]]: 40, [M[1]]: 20, [M[3]]: 20, [M[5]]: 20 } },
] }));
// The long itemised receipt: 45 lines, two people per line, entered via the API.
const dishes = ['Edamame with sea salt', 'Chicken karaage (6 pcs)', 'Tsukune skewers with tare', 'Negima skewers', 'Gyoza (pan-fried, 6 pcs)', 'Agedashi tofu', 'Tamagoyaki', 'Salmon sashimi (5 slices)', 'Tuna tataki with ponzu', 'Okonomiyaki Osaka-style', 'Takoyaki (8 pcs)', 'Yakisoba with pork belly', 'Kimchi pork stir-fry', 'Hokke grilled mackerel', 'Potato salad with mentaiko', 'Cucumber asazuke', 'Shishito peppers', 'Pork belly kakuni', 'Corn butter', 'Ika geso fried squid legs', 'Asahi Super Dry draft (L)', 'Kirin Ichiban draft (M)', 'Suntory highball', 'Yuzu sour', 'Umeshu on the rocks', 'Calpis sour', 'Oolong tea (unlimited)', 'Sake flight: Dassai 45, Kokuryu, Hakkaisan', 'Matcha ice cream', 'Black sesame pudding', 'Ochazuke with salmon', 'Onigiri trio (ume, okaka, salmon)', 'Miso soup with clams', 'Gyutan grilled beef tongue', 'Chicken nanban with tartar sauce', 'Zaru soba', 'Nasu dengaku', 'Ebi tempura (4 pcs)', 'Vegetable tempura assortment', 'Wagyu tataki (limited)', 'Hiyayakko cold tofu', 'Spicy tuna roll', 'Lemon sour pitcher', 'Japanese whisky tasting (3 x 15 ml)', 'Service charge (otōshi cover x 8)'];
const longItems = dishes.map((dish, i) => ({ id: `L${i + 1}-${stamp}`, name: dish, amount: (480 + ((i * 137) % 2200)) * 100, members: [M[i % 8], M[(i + 3) % 8]] }));
expenses.push(ex({ title: 'Izakaya Torikizoku Namba — long itemised receipt (45 lines)', currency: 'JPY', date: '2026-10-15', time: '20:45', fx: jpyRef, payer: M[2], items: longItems }));
// A receipt with tax, tip and a discount in GBP.
expenses.push(ex({ title: 'Farewell dinner at Dishoom King’s Cross with service and voucher', date: '2026-10-24', time: '19:00', payer: M[4], tip: 4280, discount: 2500, items: [
  { id: `f1-${stamp}`, name: 'House black daal (x3)', amount: 2970, members: M },
  { id: `f2-${stamp}`, name: 'Chicken ruby (x2) and lamb raan', amount: 5980, members: pick(0, 1, 2, 3) },
  { id: `f3-${stamp}`, name: 'Paneer tikka and okra fries', amount: 2140, members: pick(4, 5, 6, 7) },
  { id: `f4-${stamp}`, name: 'Bottomless chai and lassi', amount: 3600, members: M },
] }));

const payments = [
  { id: `p1-${stamp}`, from: M[1], to: M[0], amount: 25000, date: '2026-10-25', method: 'Monzo', note: 'First instalment for the ryokan and flights' },
  { id: `p2-${stamp}`, from: M[3], to: M[2], amount: 12050, date: '2026-10-25', method: 'Bank transfer' },
  { id: `p3-${stamp}`, from: M[4], to: M[5], amount: 30000, date: '2026-10-26', method: 'Revolut', note: 'Villa share — balance to follow after payday' },
  { id: `p4-${stamp}`, from: M[6], to: M[0], amount: 5000, date: '2026-10-26' },
  { id: `p5-${stamp}`, from: M[7], to: M[2], amount: 18000, date: '2026-10-27', method: 'Wise' },
  { id: `p6-${stamp}`, from: M[3], to: M[0], amount: 7525, date: '2026-10-27', note: 'Cash handed over at the airport' },
  { id: `p7-${stamp}`, from: M[5], to: M[1], amount: 4400, date: '2026-10-28' },
  { id: `p8-${stamp}`, from: M[6], to: M[5], amount: 9999, date: '2026-10-29', method: 'PayPal' },
];
const drafts = [
  { id: `d1-${stamp}`, title: 'Lawson konbini — late-night snacks (needs assignment)', currency: 'JPY', date: '2026-10-16', time: '23:40', timezone: 'Asia/Tokyo', payer: M[7], status: 'review', tax: 0, tip: 0, discount: 0,
    items: [{ id: `d1i1-${stamp}`, name: 'Famichiki', amount: 25000, members: [] }, { id: `d1i2-${stamp}`, name: 'Strong Zero 500ml', amount: 23800, members: [] }, { id: `d1i3-${stamp}`, name: 'Pocky (x3)', amount: 48600, members: [M[7]] }] },
  { id: `d2-${stamp}`, title: '', currency: null, payer: M[0], status: 'waiting', tax: 0, tip: 0, discount: 0, items: [] },
  { id: `d3-${stamp}`, title: 'Bar Basso — Negroni sbagliato round', currency: 'EUR', date: '2026-10-22', time: '22:00', timezone: 'Europe/Rome', payer: M[3], status: 'review', tax: 0, tip: 0, discount: 0,
    items: [{ id: `d3i1-${stamp}`, name: 'Negroni sbagliato', amount: 9600, members: pick(3, 5, 6, 7) }] },
];
const big = { id: `trip-big-${stamp}`, name: 'Kyoto, Osaka & Lake Como — Autumn Grand Tour 2026', currency: 'GBP', startDate: '2026-10-10', endDate: '2026-10-24', budget: 4000000,
  members, expenses, payments, drafts };
const porto = { id: `trip-porto-${stamp}`, name: 'Weekend in Porto', currency: 'EUR', startDate: '2026-11-06', endDate: '2026-11-08',
  members: [{ id: `pm1-${stamp}`, name: 'Alexandra' }, { id: `pm2-${stamp}`, name: 'Inês Carvalho' }, { id: `pm3-${stamp}`, name: 'Jonas Becker' }],
  expenses: [{ id: `pe1-${stamp}`, title: 'Francesinha lunch at Café Santiago', date: '2026-11-07', time: '13:00', timezone: 'Europe/Lisbon', currency: 'EUR', payer: `pm2-${stamp}`, tax: 0, tip: 0, discount: 0,
    items: [{ id: `pe1i-${stamp}`, name: 'Francesinha lunch', amount: 5640, members: [`pm1-${stamp}`, `pm2-${stamp}`, `pm3-${stamp}`] }] }],
  payments: [], drafts: [] };
const HM = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map(k => `${k}-${stamp}`);
const hokkaido = { id: `trip-hok-${stamp}`, name: 'Hokkaido powder week', currency: 'JPY', startDate: '2027-01-20', endDate: '2027-01-27',
  members: ['Alexandra', 'Kenji Watanabe', 'Lucía Fernández-Ordóñez', 'Mei Lin', 'Niamh O’Sullivan-Brennan', 'Olu Adeyemi'].map((nm, i) => ({ id: HM[i], name: nm })),
  expenses: [
    { id: `hk1-${stamp}`, title: 'Niseko chalet, seven nights (deposit + balance)', date: '2027-01-20', time: '15:00', timezone: 'Asia/Tokyo', currency: 'JPY', payer: HM[0], tax: 0, tip: 0, discount: 0, items: [{ id: `hk1i-${stamp}`, name: 'Chalet deposit (cap is ¥1,000,000 per line)', amount: 48000000, members: HM }, { id: `hk1j-${stamp}`, name: "Chalet balance", amount: 48000000, members: HM }] },
    { id: `hk2-${stamp}`, title: 'Six-day lift passes, all mountain', date: '2027-01-21', time: '08:00', timezone: 'Asia/Tokyo', currency: 'JPY', payer: HM[1], tax: 0, tip: 0, discount: 0, items: [{ id: `hk2i-${stamp}`, name: 'Lift passes', amount: 54360000, members: HM }] },
    { id: `hk3-${stamp}`, title: 'Ski school private lesson (beginners)', date: '2027-01-22', time: '09:00', timezone: 'Asia/Tokyo', currency: 'JPY', payer: HM[2], tax: 0, tip: 0, discount: 0, items: [{ id: `hk3i-${stamp}`, name: 'Lesson', amount: 8800000, members: [HM[2], HM[3], HM[5]] }] },
    { id: `hk4-${stamp}`, title: 'Airport transfer from Chitose (GBP card)', date: '2027-01-20', time: '11:00', timezone: 'Asia/Tokyo', currency: 'GBP', fx: { rate: 192.31, asOf: '2027-01-20', source: 'manual' }, payer: HM[4], tax: 0, tip: 0, discount: 0, items: [{ id: `hk4i-${stamp}`, name: 'Transfer', amount: 41000, members: HM }] },
  ], payments: [{ id: `hp1-${stamp}`, from: HM[3], to: HM[0], amount: 5000000, date: '2027-01-28' }], drafts: [] };
const SM = ['s1', 's2', 's3'].map(k => `${k}-${stamp}`);
const stress = { id: `trip-stress-${stamp}`, name: 'Stress case: near-cap amounts', currency: 'GBP',
  members: ['Alexandra', 'Partner Two', 'Partner Three'].map((nm, i) => ({ id: SM[i], name: nm })),
  expenses: [{ id: `st1-${stamp}`, title: 'Chalet purchase deposit with a very long description that keeps going', date: '2026-11-01', time: '10:00', timezone: 'Europe/London', currency: 'GBP', payer: SM[0], tax: 0, tip: 0, discount: 0,
    items: [{ id: `st1a-${stamp}`, name: 'Line one', amount: 48000000, members: SM }, { id: `st1b-${stamp}`, name: 'Line two', amount: 48000000, members: SM }] }],
  payments: [], drafts: [] };

const l = await getLedger(owner);
const w = await postLedger(owner, { trips: [big, porto, hokkaido, stress] }, l.body.revision);
console.log('write', w.status, JSON.stringify(w.body).slice(0, 400));
const after = await getLedger(owner);
console.log('trips', after.body.data.trips.map(t => `${t.name}: ${t.expenses.length} expenses, ${t.payments.length} payments, ${t.drafts.length} drafts`));
fs.writeFileSync(`${SCRATCH}/big-owner.json`, JSON.stringify({ cookie: owner.cookie, email: owner.email, stamp, trips: { big: big.id, porto: porto.id, hokkaido: hokkaido.id, stress: stress.id }, M }, null, 2));
