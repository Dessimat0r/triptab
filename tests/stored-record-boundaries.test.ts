import assert from 'node:assert/strict';
import test from 'node:test';
import { builtInOffers } from '../lib/offer-rules';
import { createReceiptOperationWorker } from './helpers/receipt-operation-worker';

test('stored offers and language preferences fail safely on API, export and MCP reads', async t => {
  const f = await createReceiptOperationWorker({
    bindings: { TRIPTAB_PRIVATE_ACCOUNTS: '[["op-owner","op-owner"],["op-other","op-other"]]' },
  });
  try {
    const offer = builtInOffers.fixed;
    const preferences = { readingLanguage: 'fr', primaryVersion: 'receipt', itemVersions: {} };
    const saveOffer = (data: string) => f.database.prepare(
      'INSERT OR REPLACE INTO receipt_offer_rules (user_id,rule_key,data) VALUES (?, ?, ?)',
    ).bind(f.owner.id, 'fixture-offer', data).run();
    const savePreferences = (data: string) => f.database.prepare(
      'INSERT OR REPLACE INTO trip_language_preferences (user_id,trip_id,data,revision) VALUES (?, ?, ?, 1)',
    ).bind(f.owner.id, f.tripId, data).run();
    const offers = () => f.request('/api/receipt/offer-rules');
    const languages = () => f.request(`/api/trip-language?tripId=${f.tripId}`);
    const accountExport = () => f.request('/api/export?scope=account');
    const mcpContext = () => f.requestAs({ provider: { id: f.owner.id } }, '/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 'stored-fixture', method: 'tools/call', params: {
        name: 'get_receipt_context', arguments: { tripId: f.tripId, draftId: 'op-draft' },
      } }),
    });
    await saveOffer(JSON.stringify(offer));
    await savePreferences(JSON.stringify(preferences));
    assert.deepEqual(await (await offers()).json(), [offer]);
    assert.deepEqual((await (await languages()).json() as { preferences: unknown }).preferences, preferences);
    const exported = await (await accountExport()).json() as { savedOfferRules: unknown; languagePreferences: unknown };
    assert.deepEqual(exported.savedOfferRules, [offer]);
    assert.deepEqual(exported.languagePreferences, [{ tripId: f.tripId, preferences }]);
    const rpc = await mcpContext();
    assert.equal(rpc.status, 200);
    const reply = await rpc.json() as { result: { content: { text: string }[] } };
    const context = JSON.parse(reply.result.content[0].text);
    assert.equal(context.readingLanguage, preferences.readingLanguage);
    assert.deepEqual(context.savedOfferRules, [offer]);

    const marker = 'private-stored-record-marker';
    for (const [record, methods] of Object.entries({
      offer: { save: saveOffer, healthy: offer, api: offers },
      language: { save: savePreferences, healthy: preferences, api: languages },
    })) {
      for (const [kind, data] of Object.entries({
        'invalid JSON': `{"marker":"${marker}"`,
        ...(record === 'language' ? { 'empty JSON text': '' } : {}),
        'schema-invalid JSON': JSON.stringify(record === 'offer'
          ? { ...offer, rule: { ...offer.rule, benefit: marker } }
          : { ...preferences, readingLanguage: marker }),
      })) {
        await t.test(`${record}, ${kind}`, async () => {
          await methods.save(data);
          try {
            const responses = await Promise.all([methods.api(), accountExport(), mcpContext()]);
            const bodies = await Promise.all(responses.map(response => response.text()));
            assert.deepEqual(responses.map(response => response.status), [500, 500, 500], JSON.stringify(bodies));
            for (const [index, body] of bodies.entries()) {
              assert.match(body, /try again shortly/i);
              assert.doesNotMatch(body, /private-stored-record-marker|ZodError|SyntaxError|prepare\(|receipt_offer_rules|trip_language_preferences/);
              assert.match(responses[index].headers.get('cache-control') ?? '', /no-store/);
              assert.equal(responses[index].headers.has('content-disposition'), false);
            }
            assert.deepEqual(JSON.parse(bodies[2]), { jsonrpc: '2.0', id: 'stored-fixture', error: {
              code: -32603, message: 'Unable to complete this request right now. Try again shortly.',
            } });
            const query = record === 'offer'
              ? f.database.prepare('SELECT data FROM receipt_offer_rules WHERE user_id=? AND rule_key=?').bind(f.owner.id, 'fixture-offer')
              : f.database.prepare('SELECT data FROM trip_language_preferences WHERE user_id=? AND trip_id=?').bind(f.owner.id, f.tripId);
            assert.equal(await query.first('data'), data);
          } finally { await methods.save(JSON.stringify(methods.healthy)); }
        });
      }
    }
    assert.equal((await f.request('/api/receipt/offer-rules', { method: 'PUT', body: JSON.stringify({ ...offer, rule: { ...offer.rule, benefit: marker } }) })).status, 400);
    assert.equal((await f.request('/api/trip-language', { method: 'POST', body: JSON.stringify({
      accountId: f.owner.id, tripId: f.tripId, revision: 1, readingLanguage: marker,
    }) })).status, 400);
  } finally { await f.dispose(); }
});
