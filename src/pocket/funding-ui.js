(() => {
  const el = (name, text) => { const node = document.createElement(name); if (text) node.textContent = text; return node; };
  const value = (root, key) => root.querySelector(`[data-k="${key}"]`)?.value;
  const names = { owned: 'Already owned', cash: 'Buy with savings', financed: 'Finance the purchase' };
  const rentWords = /\b(rent|rental|apartment|flat)\b/i;

  function mount(form, event, accounts = [], events = []) {
    const box = el('fieldset'); box.style.cssText = 'min-width:0;margin:12px 0;padding:12px;border:1px solid var(--line);border-radius:12px'; box.dataset.rentFunding = '';
    box.append(el('legend', 'Rental property'));
    const properties = accounts.filter(a => a.kind === 'property');
    const linkedProperty = event.kind === 'income' && properties.some(a => a.id === event.holdingId);
    box.dataset.wasLinked = linkedProperty ? 'yes' : 'no';
    const f = event.funding || (linkedProperty ? { mode: 'owned' } : {});
    const controls = {};
    const field = (key, title, type = 'number', current = f[key] ?? '') => {
      const wrap = el('div'); wrap.className = 'field';
      const id = 'rental-funding-' + key;
      const lab = el('label', title); lab.htmlFor = id;
      const input = el(type === 'select' ? 'select' : 'input'); input.id = id;
      if (type !== 'select') { input.type = type; if (type === 'number') { input.min = 0; input.step = 'any'; input.inputMode = 'decimal'; } }
      input.value = current; controls[key] = input; wrap.append(lab, input); box.append(wrap); return input;
    };
    const mode = field('mode', 'How is the apartment funded?', 'select');
    const options = [['', 'Other income or funding unspecified'], ...Object.entries(names)];
    for (const [k,v] of options) mode.add(new Option(v,k));
    mode.value = f.mode || '';
    const property = field('holdingId','Property in Worth','select');
    property.add(new Option('No linked property',''));
    for (const a of properties) {
      if (events.some(other => other.kind === 'income' && other.id !== event.id && other.holdingId === a.id)) continue;
      property.add(new Option(a.label || 'Property',a.id));
    }
    property.value = linkedProperty ? event.holdingId : '';
    const note = el('div'); note.className = 'note'; box.append(note);
    field('costs','Monthly operating costs','number', f.costs ?? '');
    field('price','Purchase price');
    field('purchaseAt','Purchase date','date', f.purchaseAt ? new Date(f.purchaseAt).toISOString().slice(0,10) : '');
    field('down','Down payment'); field('termMonths','Loan term in months');
    field('apr','Annual loan rate (%)'); field('payment','Contractual monthly instalment (optional)');
    function update() {
      const kind = value(form,'kind'); box.hidden = kind !== 'income';
      const m = mode.value;
      for (const [k,c] of Object.entries(controls)) {
        c.parentElement.hidden = k === 'mode' ? false : !m || (k !== 'costs' && (m === 'owned' || !['price','purchaseAt'].includes(k) && m !== 'financed'));
      }
      controls.holdingId.parentElement.hidden = m !== 'owned' || !properties.length;
      controls.apr.disabled = !!controls.payment.value;
      const currency = value(form,'currency') || event.currency || '';
      note.textContent = !m ? 'For rental income, choose its funding source to check when the rent can start.'
        : m === 'owned' ? `Enter rent and monthly costs in ${currency}. The plan counts the rent left after these costs.`
        : `Enter price, costs and payments in ${currency}. Rent starts once the purchase is funded. The model checks available money before the purchase month’s ordinary income.`;
    }
    mode.onchange = update; controls.payment.oninput = update;
    form.querySelector('[data-k="currency"]')?.addEventListener('change',update);
    form.querySelector('[data-k="kind"]')?.addEventListener('change',update);
    const before = form.querySelector('.note'); form.insertBefore(box, before); update();
  }
  function read(form) {
    const box = form.querySelector('[data-rent-funding]');
    const clear = box?.dataset.wasLinked === 'yes' ? { holdingId: null } : {};
    if (value(form,'kind') !== 'income') return { funding: null, ...clear };
    const get = k => form.querySelector('#rental-funding-' + k)?.value ?? '';
    const mode = get('mode'); if (!mode) return { funding: null, ...clear };
    const fields = mode === 'owned' ? ['costs'] : mode === 'cash' ? ['costs','price','purchaseAt'] : ['costs','price','purchaseAt','down','termMonths','apr','payment'];
    const funding = Object.fromEntries([['mode',mode],...fields.map(k=>[k,k==='costs' && get(k)==='' ? 0 : get(k)])]);
    return { funding, ...clear, ...(mode === 'owned' ? { holdingId: get('holdingId') || null } : {}) };
  }
  function summary(event, checks, base) {
    if (event.kind !== 'income') return '';
    const f = event.funding;
    if (!f) return !event.holdingId && rentWords.test(event.label || '') ? 'Funding unverified · rent is assumed' : '';
    const check = (checks || []).find(c => c.id === event.id);
    if (check?.status === 'shortfall') return `Purchase short by ${Math.ceil(check.gap).toLocaleString()} ${base || ''} · rent excluded`;
    if (check?.status === 'confirm-purchase') return 'Purchase date passed · confirm ownership to include rent';
    return `${names[f.mode] || ''}${f.costs ? ` · ${Number(f.costs).toLocaleString()} ${event.currency} monthly costs` : ''}`;
  }
  window.PocketFunding = { mount, read, summary };
})();
