/* The offline screen records new entries only; it never replaces a ledger. */
(() => {
  'use strict';
  const store = globalThis.TripTabOffline;
  const t = globalThis.TripTabUi.t;
  const status = document.getElementById('capture-status'),
    form = document.getElementById('offline-expense'),
    holiday = document.getElementById('capture-trip');
  const payer = document.getElementById('capture-payer'),
    people = document.getElementById('capture-people'),
    currency = document.getElementById('capture-currency');
  let context, shared, trip;
  let dirty = false, retrying = false, saving = false;
  // Same limit as lib/amount-text.ts, in hundredths: 1,000,000 whole units.
  const MAX_AMOUNT = 100000000;
  const amountField = document.getElementById('capture-amount'),
    amountError = document.getElementById('capture-amount-error'),
    submitButton = form.querySelector('button');
  // Exact on the typed digits, so a very long paste cannot wrap to a small number.
  function amountOverLimit(text) {
    const match = /^(\d*)(?:\.(\d{0,2}))?$/.exec(text.trim().replace(',', '.'));
    if (!match || !(match[1] || match[2])) return false;
    return BigInt(match[1] || '0') * BigInt(100) + BigInt((match[2] || '').padEnd(2, '0') || '0') > BigInt(MAX_AMOUNT);
  }
  function limitMessage() {
    const code = currency.value || (trip && trip.currency) || 'GBP';
    const whole = quantum(code) > 1;
    let max;
    try {
      max = new Intl.NumberFormat(globalThis.TripTabUi.locale, { style: 'currency', currency: code, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 }).format(MAX_AMOUNT / 100);
    } catch { max = `${(MAX_AMOUNT / 100).toLocaleString('en-GB')} ${code}`; }
    return t('Too large to record. The most TripTab can record in one amount is {max}. Your entry has not been changed.', { max });
  }
  // The typed text is never altered. The field says why, and saving is off
  // until the amount is corrected.
  function checkAmount() {
    const over = amountOverLimit(amountField.value);
    amountField.setAttribute('aria-invalid', over ? 'true' : 'false');
    amountError.hidden = !over;
    amountError.textContent = over ? limitMessage() : '';
    submitButton.disabled = over || saving;
    return over;
  }
  const quantum = (code) => ['ISK', 'JPY', 'KRW', 'VND', 'CLP'].includes(code) ? 100 : 1;
  // Same decimal rational as convertAmount on the server. Never divide the
  // floating-point rate by the settlement quantum before rounding a tie.
  function convertedAmount(amount, rate, currencyCode) {
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isFinite(rate) || rate <= 0) return null;
    const [mantissa, exponent = '0'] = rate.toString().toLowerCase().split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    const scale = fraction.length - Number(exponent);
    const power = BigInt(10) ** BigInt(Math.abs(scale));
    const unit = BigInt(quantum(currencyCode));
    const numerator = BigInt(amount) * BigInt(whole + fraction) * (scale < 0 ? power : BigInt(1));
    const denominator = (scale > 0 ? power : BigInt(1)) * unit;
    const result = Number((numerator / denominator
      + (numerator % denominator * BigInt(2) >= denominator ? BigInt(1) : BigInt(0))) * unit);
    return Number.isSafeInteger(result) && result > 0 && result <= 100000000 ? result : null;
  }
  const option = (select, value, label) => {
    const item = document.createElement('option');
    item.value = value;
    item.textContent = label;
    select.append(item);
  };
  const notice = (value, reveal = false) => {
    status.textContent = t(value);
    if (reveal) {
      // Leaving the input dismisses the on-screen keyboard. The status is
      // above the form, so explicitly bring it into the visible scroll area.
      status.focus({ preventScroll: true });
      status.scrollIntoView({ block: 'center' });
    }
  };
  const markDirty = (event) => { if (event.target !== holiday) dirty = true; };
  form.addEventListener('input', markDirty);
  form.addEventListener('change', markDirty);
  const retry = document.getElementById('capture-retry');
  retry.addEventListener('click', async (event) => {
    if (!dirty && !shared && !saving && !retrying) return;
    event.preventDefault();
    if (saving || retrying) return;
    retrying = true;
    try {
      // A fetch is never given the worker's navigation fallback. Keep the
      // current document and its file input until the origin responds.
      const response = await fetch(retry.href, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      await response.body?.cancel();
      if (!response.ok) throw Error();
      if (!saving && ((!dirty && !shared) ||
        window.confirm(t('Discard this unfinished expense and return to TripTab?')))) {
        location.assign(retry.href);
      }
    } catch {
      if (!saving && (dirty || shared)) notice('TripTab is still unreachable. Your details are still here.', true);
    } finally {
      retrying = false;
    }
  });
  let peopleTouched = false;
  people.addEventListener('change', () => {
    peopleTouched = true;
  });
  const date = document.getElementById('capture-date');
  date.value = new Date(Date.now() - new Date().getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  function selectTrip(keepPurchase = false) {
    const previousPayer = payer.value,
      previousCurrency = currency.value;
    trip = context.trips.find((value) => value.id === holiday.value);
    payer.replaceChildren();
    people.replaceChildren();
    for (const member of trip.members) {
      option(payer, member.id, member.name);
      const label = document.createElement('label'),
        input = document.createElement('input');
      input.type = 'checkbox';
      input.value = member.id;
      input.checked =
        !member.retired &&
        (!member.joinedOn || member.joinedOn <= date.value) &&
        (!member.leftOn || member.leftOn >= date.value);
      label.append(
        input,
        document.createTextNode(
          member.name +
            ((member.weight ?? 1) > 1 ? ` ${t('(counts as {count})', { count: member.weight })}` : ''),
        ),
      );
      people.append(label);
    }
    payer.value =
      trip.members.find((member) => member.userId === context.accountId)?.id ??
      trip.members[0].id;
    currency.value = trip.currency;
    document.getElementById('rate-currency').textContent = trip.currency;
    if (keepPurchase) {
      payer.value = previousPayer;
      currency.value = previousCurrency;
    }
    selectCurrency();
  }
  function selectCurrency() {
    document.getElementById('capture-rate-field').hidden =
      currency.value === trip.currency;
    document.getElementById('capture-rate-confirm').hidden =
      currency.value === trip.currency;
    previewAmount();
  }
  function previewAmount() {
    checkAmount();
    document.getElementById('capture-rate-checked').checked = false;
    const amount = Number(
        document.getElementById('capture-amount').value.replace(',', '.'),
      ),
      rate = Number(
        document.getElementById('capture-rate').value.replace(',', '.'),
      );
    const converted = trip && currency.value !== trip.currency
      ? convertedAmount(Math.round(amount * 100), rate, trip.currency)
      : null;
    const digits = trip && quantum(trip.currency) > 1 ? 0 : 2;
    document.getElementById('capture-converted').textContent =
      converted === null
        ? ''
        : t('Converted total: {amount} {currency}', { amount: new Intl.NumberFormat(globalThis.TripTabUi.locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(converted / 100), currency: trip.currency });
  }
  document
    .getElementById('capture-amount')
    .addEventListener('input', previewAmount);
  document
    .getElementById('capture-rate')
    .addEventListener('input', previewAmount);
  function clearPurchaseFields() {
    document.getElementById('capture-title').value = '';
    amountField.value = '';
    document.getElementById('capture-rate').value = '';
    document.getElementById('capture-photo').value = '';
    document.getElementById('capture-rate-checked').checked = false;
  }
  holiday.addEventListener('change', () => {
    if (!trip || holiday.value === trip.id) return;
    if (saving || (dirty && !window.confirm(t('Discard this unfinished expense and change holiday?')))) {
      holiday.value = trip.id;
      return;
    }
    clearPurchaseFields();
    dirty = false;
    peopleTouched = false;
    selectTrip();
  });
  currency.addEventListener('change', selectCurrency);
  date.addEventListener('change', () => {
    if (!peopleTouched) selectTrip(true);
  });
  Promise.resolve()
    .then(async () => {
      const active = await store.operation('settings', 'get', 'active');
      if (!active) {
        notice(
          'Enable offline capture in TripTab while connected. Your pending expenses remain on this device.',
        );
        return;
      }
      context = await store.operation('contexts', 'get', active.accountId);
      if (!context?.trips.length) {
        notice('Open TripTab online to refresh your holidays first.');
        return;
      }
      for (const value of context.trips) option(holiday, value.id, value.kind === 'bill' ? `${t('Bill')} · ${value.name}` : value.name);
      for (const value of context.currencies)
        option(currency, value.code, `${value.code} · ${globalThis.TripTabUi.currencyName(value.code, value.name)}`);
      selectTrip();
      form.hidden = false;
      const pending = (await store.operation('queue', 'getAll')).filter(
        (entry) => entry.accountId === context.accountId,
      );
      notice(t('{count} expenses waiting to sync for {name}.', { count: pending.length, name: context.name }));
      const photos = await store.operation('shared', 'getAll');
      shared = photos.find((photo) => photo.createdAt >= Date.now() - 86400000);
      if (shared) document.getElementById('capture-shared').hidden = false;
    })
    .catch(() =>
      notice(
        'This browser cannot save offline. Reconnect to record the expense.',
      ),
    );
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (saving) return;
    // Enter in a field or any other route to submit meets the same refusal.
    if (checkAmount()) { notice(limitMessage()); amountField.focus(); return; }
    saving = true;
    // Do not let an edit made during the asynchronous IndexedDB/photo write
    // be cleared when the previous values are acknowledged.
    const controls = [...form.querySelectorAll('input, select, button')];
    const previouslyDisabled = controls.map(control => control.disabled);
    controls.forEach(control => { control.disabled = true; });
    try {
      const text = document
        .getElementById('capture-amount')
        .value.trim()
        .replace(',', '.');
      if (!/^\d+(?:\.\d{1,2})?$/.test(text))
        throw Error('Enter an amount with at most two decimal places.');
      const amount = Math.round(Number(text) * 100),
        members = [...people.querySelectorAll('input:checked')].map(
          (input) => input.value,
        );
      if (
        !Number.isSafeInteger(amount) ||
        amount <= 0 ||
        amount > 100000000 ||
        !members.length
      )
        throw Error('Enter a positive amount and choose who shares it.');
      const id = crypto.randomUUID(),
        current = new Date(),
        title = document.getElementById('capture-title').value.trim();
      if (!title || title.length > 200) throw Error('Enter an expense name.');
      const rate = Number(
        document.getElementById('capture-rate').value.replace(',', '.'),
      );
      if (
        currency.value !== trip.currency &&
        (!Number.isFinite(rate) || rate <= 0)
      )
        throw Error(
          t('Enter a manual rate in {currency}, or use that currency for the amount.', { currency: trip.currency }),
        );
      if (
        amount % quantum(currency.value)
      )
        throw Error(t('{currency} totals must be whole currency units.', { currency: currency.value }));
      if (
        currency.value !== trip.currency &&
        (!document.getElementById('capture-rate-checked').checked ||
          convertedAmount(amount, rate, trip.currency) === null)
      )
        throw Error(
          'Check the manual rate and converted total before saving. The converted amount must be within the expense limit.',
        );
      const memberWeights = Object.fromEntries(
        trip.members
          .filter((member) => (member.weight ?? 1) > 1)
          .map((member) => [member.id, member.weight]),
      );
      const expense = {
        id,
        title,
        date: date.value,
        time: current.toTimeString().slice(0, 5),
        timezone:
          Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/London',
        currency: currency.value,
        payer: payer.value,
        items: [{ id: crypto.randomUUID(), name: title, amount, members }],
        tax: 0,
        tip: 0,
        discount: 0,
        source: 'manual',
        adjustmentAllocation: quantum(trip.currency) > 1 ? 'native-settlement-v2' : 'native-minor-units',
        ...(Object.keys(memberWeights).length ? { memberWeights } : {}),
        ...(currency.value !== trip.currency
          ? { fx: { rate, asOf: date.value, source: 'manual' } }
          : {}),
      };
      const photo =
        document.getElementById('capture-photo').files[0] || shared?.photo;
      const sharedId = !document.getElementById('capture-photo').files.length && shared?.id;
      if (sharedId && !store.replace) throw Error('Reload TripTab to save this shared photo.');
      await store.enqueue({
        id,
        accountId: context.accountId,
        tripId: trip.id,
        expense,
        photo,
        createdAt: Date.now(),
      }, sharedId, trip.currency);
      if (sharedId) {
        shared = null;
        document.getElementById('capture-shared').hidden = true;
      }
      clearPurchaseFields();
      dirty = false;
      previewAmount();
      notice('Saved on this device. Open TripTab when connected to sync it.', true);
    } catch (error) {
      notice(
        error instanceof Error
          ? t(error.message)
          : 'Unable to save. Your details are still here.',
      );
    } finally {
      saving = false;
      controls.forEach((control, index) => { control.disabled = previouslyDisabled[index]; });
      checkAmount();
    }
  });
})();
