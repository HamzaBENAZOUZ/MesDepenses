/* Mes Dépenses : équilibre des comptes, 100 % local (localStorage). */
(() => {
  'use strict';

  const STORAGE_KEY = 'mesdepenses.v1';
  const HISTORY_PAGE = 30;

  const DEFAULT_ACCOUNTS = [
    { id: 'lcl', name: 'LCL', role: 'Salaire & dividendes', color: 'var(--lcl)', initial: 0 },
    { id: 'bourso', name: 'Boursobank', role: 'Crédit immo & voiture', color: 'var(--bourso)', initial: 0 },
    { id: 'revolut', name: 'Revolut', role: 'Dépenses du quotidien', color: 'var(--revolut)', initial: 0 },
  ];

  const DEFAULT_CATEGORIES = [
    'Salaire', 'Dividendes', 'Crédit immo', 'Crédit voiture', 'Assurance', 'Copropriété',
    'Impôts', 'Pension', 'Épargne', 'Courses', 'Transport', 'Loisirs', 'Santé', 'Vacances', 'Remboursement',
  ];

  // ---------- état ----------
  const blankState = () => ({
    version: 1,
    accounts: DEFAULT_ACCOUNTS.map(a => ({ ...a })),
    movements: [],   // {id, date, type:'in'|'out'|'transfer', accountId, toAccountId?, amount, label, category}
    provisions: [],  // {id, name, accountId, target, saved, due}
    // Charges / retraits réguliers. paid[mois] = id du mouvement, ou 'skip' si ignoré ce mois-là.
    // auto : retiré automatiquement le jour `day`, tous les `freq` mois à partir de `since`.
    // toAccountId renseigné = virement programmé vers ce compte, sinon simple retrait.
    charges: [],     // {id, label, amount, accountId, toAccountId, day, freq, auto, since:'2026-12', paid: {'2026-12': movementId|'skip'}}
    alerts: [],      // {id, accountId, threshold, basis:'solde'|'disponible', enabled, triggered}
  });

  let state = load();
  let historyLimit = HISTORY_PAGE;

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return normalize(JSON.parse(raw));
    } catch (e) { console.warn('Lecture impossible', e); }
    return blankState();
  }

  function normalize(s) {
    const base = blankState();
    if (!s || typeof s !== 'object') return base;
    const accounts = Array.isArray(s.accounts) && s.accounts.length ? s.accounts : base.accounts;
    return {
      version: 1,
      accounts: accounts.map(a => ({
        id: String(a.id), name: String(a.name || a.id), role: String(a.role || ''),
        color: String(a.color || 'var(--primary)'), initial: num(a.initial),
      })),
      movements: (Array.isArray(s.movements) ? s.movements : []).map(m => ({
        id: String(m.id || uid()), date: String(m.date || today()), type: ['in', 'out', 'transfer'].includes(m.type) ? m.type : 'out',
        accountId: String(m.accountId), toAccountId: m.toAccountId ? String(m.toAccountId) : undefined,
        amount: Math.abs(num(m.amount)), label: String(m.label || ''), category: String(m.category || ''),
      })),
      provisions: (Array.isArray(s.provisions) ? s.provisions : []).map(p => ({
        id: String(p.id || uid()), name: String(p.name || ''), accountId: String(p.accountId),
        target: num(p.target), saved: num(p.saved), due: p.due ? String(p.due) : '',
      })),
      charges: (Array.isArray(s.charges) ? s.charges : []).map(c => ({
        id: String(c.id || uid()), label: String(c.label || ''), amount: num(c.amount),
        accountId: String(c.accountId), paid: (c.paid && typeof c.paid === 'object') ? c.paid : {},
        day: Math.min(31, Math.max(1, parseInt(c.day, 10) || 1)), freq: [1, 2, 3, 6, 12].includes(+c.freq) ? +c.freq : 1,
        auto: !!c.auto, since: /^\d{4}-\d{2}$/.test(c.since) ? c.since : monthKey(),
        toAccountId: c.toAccountId && c.toAccountId !== c.accountId ? String(c.toAccountId) : '',
      })),
      alerts: (Array.isArray(s.alerts) ? s.alerts : []).map(a => ({
        id: String(a.id || uid()), accountId: String(a.accountId), threshold: num(a.threshold),
        basis: a.basis === 'disponible' ? 'disponible' : 'solde', enabled: a.enabled !== false, triggered: !!a.triggered,
      })),
    };
  }

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); return true; }
    catch (e) { toast('Enregistrement impossible : stockage plein ou bloqué'); return false; }
  }
  function save() {
    checkAlerts(false);
    persist();
    render();
  }

  // ---------- utilitaires ----------
  function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function num(v) { const n = typeof v === 'number' ? v : parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; }
  function today() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function monthKey(date) { return (date || today()).slice(0, 7); }
  const eur = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  function money(n) { return eur.format(n); }
  function signed(n) { return (n > 0 ? '+' : '') + eur.format(n); }
  function fmtDate(d) { const [y, m, j] = d.split('-'); return `${j}/${m}/${y}`; }
  function monthLabel(key) { const [y, m] = key.split('-'); return new Date(+y, +m - 1, 1).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }); }
  function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }
  function esc(s) { return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function acc(id) { return state.accounts.find(a => a.id === id); }
  function accName(id) { return acc(id)?.name ?? '?'; }
  const $ = sel => document.querySelector(sel);

  let toastTimer, importantUntil = 0;
  // important : message d'alerte qui ne doit pas être écrasé par une confirmation banale
  function toast(msg, important = false) {
    if (!important && Date.now() < importantUntil) return;
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    const ms = important ? 5000 : 2600;
    if (important) importantUntil = Date.now() + ms;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
  }

  // ---------- calculs ----------
  function balance(accountId) {
    const a = acc(accountId); let b = a ? a.initial : 0;
    for (const m of state.movements) {
      if (m.type === 'in' && m.accountId === accountId) b += m.amount;
      else if (m.type === 'out' && m.accountId === accountId) b -= m.amount;
      else if (m.type === 'transfer') {
        if (m.accountId === accountId) b -= m.amount;
        if (m.toAccountId === accountId) b += m.amount;
      }
    }
    return Math.round(b * 100) / 100;
  }
  function provisioned(accountId) {
    return state.provisions.filter(p => p.accountId === accountId).reduce((s, p) => s + p.saved, 0);
  }
  // Montant net qui va encore sortir du compte ce mois-ci (retraits et virements
  // programmés pas encore passés). Négatif si le compte va surtout recevoir.
  function upcoming(accountId, key = monthKey()) {
    let s = 0;
    for (const c of state.charges) {
      if (!isDueMonth(c, key) || key in c.paid) continue;
      if (c.accountId === accountId) s += c.amount;
      if (c.toAccountId === accountId) s -= c.amount;
    }
    return Math.round(s * 100) / 100;
  }
  function balanceAt(accountId, dateMax) {
    const a = acc(accountId); let b = a ? a.initial : 0;
    for (const m of state.movements) {
      if (m.date > dateMax) continue;
      b += flowFor(m, accountId);
    }
    return Math.round(b * 100) / 100;
  }
  // Effet d'un mouvement sur un compte (+ entrée, − sortie)
  function flowFor(m, accountId) {
    if (m.type === 'in') return m.accountId === accountId ? m.amount : 0;
    if (m.type === 'out') return m.accountId === accountId ? -m.amount : 0;
    return (m.toAccountId === accountId ? m.amount : 0) - (m.accountId === accountId ? m.amount : 0);
  }

  // ---------- retraits réguliers ----------
  const FREQ_LABEL = { 1: 'chaque mois', 2: 'tous les 2 mois', 3: 'chaque trimestre', 6: 'chaque semestre', 12: 'chaque année' };
  function monthIndex(key) { const [y, m] = key.split('-').map(Number); return y * 12 + (m - 1); }
  function keyFromIndex(i) { return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; }
  function isDueMonth(c, key) {
    const d = monthIndex(key) - monthIndex(c.since);
    return d >= 0 && d % c.freq === 0;
  }
  function dueDate(c, key) {
    const [y, m] = key.split('-').map(Number);
    const last = new Date(y, m, 0).getDate();
    return `${key}-${String(Math.min(c.day, last)).padStart(2, '0')}`;
  }
  function nextDue(c) {
    for (let i = monthIndex(monthKey()); i < monthIndex(monthKey()) + 25; i++) {
      const k = keyFromIndex(i);
      if (isDueMonth(c, k) && !(k in c.paid)) return dueDate(c, k);
    }
    return '';
  }
  // Enregistre les retraits automatiques arrivés à échéance, y compris
  // ceux des mois où l'appli n'a pas été ouverte.
  function runAutoCharges() {
    const t = today(); const cur = monthIndex(monthKey()); let n = 0;
    for (const c of state.charges) {
      if (!c.auto) continue;
      for (let i = monthIndex(c.since); i <= cur; i++) {
        const k = keyFromIndex(i);
        if (!isDueMonth(c, k) || k in c.paid) continue;
        const date = dueDate(c, k);
        if (date > t) continue;
        c.paid[k] = recordCharge(c, date, true); n++;
      }
    }
    if (n) { save(); toast(n === 1 ? '1 mouvement programmé enregistré' : `${n} mouvements programmés enregistrés`); }
  }
  function recordCharge(c, date, auto) {
    const id = uid();
    if (c.toAccountId) state.movements.push({ id, date, type: 'transfer', accountId: c.accountId, toAccountId: c.toAccountId, amount: c.amount, label: c.label, category: auto ? 'Virement programmé' : 'Virement' });
    else state.movements.push({ id, date, type: 'out', accountId: c.accountId, amount: c.amount, label: c.label, category: auto ? 'Retrait automatique' : 'Charge' });
    return id;
  }
  function monthFlows(key = monthKey()) {
    let inc = 0, out = 0;
    for (const m of state.movements) {
      if (monthKey(m.date) !== key) continue;
      if (m.type === 'in') inc += m.amount; else if (m.type === 'out') out += m.amount;
    }
    return { inc, out };
  }

  // Logo de la banque (comptes par défaut), sinon pastille de couleur
  const BANK_LOGOS = { lcl: 'icons/banks/lcl.png', bourso: 'icons/banks/bourso.png', revolut: 'icons/banks/revolut.png' };
  function badge(a, size = '') {
    if (a && BANK_LOGOS[a.id]) return `<img class="logo ${size}" src="${BANK_LOGOS[a.id]}" alt="" aria-hidden="true">`;
    return `<span class="dot" style="--acc:${esc(a?.color || 'var(--primary)')}"></span>`;
  }

  // ---------- rendu ----------
  function render() {
    renderAlertBanner(); renderAccounts(); renderProvisions(); renderCharges(); renderAlerts(); renderHistory(); renderDashboard(); renderDatalists();
  }

  function renderAccounts() {
    $('#accounts').innerHTML = state.accounts.map(a => {
      const b = balance(a.id), p = provisioned(a.id), avail = b - p;
      return `<article class="card acc" style="--acc:${esc(a.color)}">
        <div class="acc-head">${badge(a, 'lg')}<div><div class="name">${esc(a.name)}</div>
        <div class="role">${esc(a.role)}</div></div></div>
        <div class="bal ${b < 0 ? 'neg' : ''}">${money(b)}</div>
        <div class="avail">Disponible : <strong class="${avail < 0 ? 'neg' : ''}">${money(avail)}</strong>${p ? ` · provisions ${money(p)}` : ''}</div>
        <div class="row">
          <button class="btn in" data-action="in" data-acc="${esc(a.id)}">+ Alimenter</button>
          <button class="btn out" data-action="out" data-acc="${esc(a.id)}">− Retirer</button>
        </div>
      </article>`;
    }).join('');
  }

  function renderProvisions() {
    const el = $('#provisions');
    if (!state.provisions.length) { el.innerHTML = '<div class="empty">Aucune provision. Ex. « Impôts fin d\'année », « Vacances ».</div>'; return; }
    el.innerHTML = state.provisions.map(p => {
      const a = acc(p.accountId);
      const pct = p.target > 0 ? Math.min(100, Math.round(p.saved / p.target * 100)) : 0;
      const meta = [a ? a.name : '?'];
      if (p.target > 0) meta.push(`objectif ${money(p.target)} (${pct} %)`);
      if (p.due) meta.push(`échéance ${fmtDate(p.due)}`);
      return `<div class="item prov">
        ${badge(a)}
        <div class="main">
          <div class="title">${esc(p.name)}</div>
          <div class="meta">${esc(meta.join(' · '))}</div>
          ${p.target > 0 ? `<div class="bar"><span style="width:${pct}%"></span></div>` : ''}
        </div>
        <div class="amt">${money(p.saved)}</div>
        <div class="btns">
          <button class="btn tiny" data-action="prov-add" data-id="${esc(p.id)}" title="Mettre de côté">+ De côté</button>
          <button class="btn tiny" data-action="prov-spend" data-id="${esc(p.id)}" title="Payer avec la provision">Utiliser</button>
          <button class="btn tiny" data-action="prov-release" data-id="${esc(p.id)}" title="Remettre dans le disponible">Libérer</button>
          <button class="icon-btn" data-action="prov-edit" data-id="${esc(p.id)}" aria-label="Modifier">✎</button>
        </div>
      </div>`;
    }).join('');
  }

  function renderCharges() {
    const el = $('#charges'); const key = monthKey();
    if (!state.charges.length) { el.innerHTML = '<div class="empty">Aucune charge. Ajoutez vos prélèvements (crédit immo, assurance…) ou importez votre fichier Excel depuis ⚙︎.</div>'; return; }
    const due = state.charges.filter(c => isDueMonth(c, key) && !c.toAccountId);
    const total = due.reduce((s, c) => s + c.amount, 0);
    const left = due.filter(c => !(key in c.paid)).reduce((s, c) => s + c.amount, 0);
    el.innerHTML = `<div class="meta hint">${esc(monthLabel(key))} : ${money(total)} au total, <strong>${money(left)}</strong> restant à payer</div>` +
      state.charges.map(c => {
        const a = acc(c.accountId);
        const dueNow = isDueMonth(c, key);
        const st = c.paid[key];
        const paid = dueNow && st && st !== 'skip', skipped = st === 'skip';
        const meta = [c.toAccountId ? `${accName(c.accountId)} → ${accName(c.toAccountId)}` : (a ? a.name : '?'), `le ${c.day} ${FREQ_LABEL[c.freq]}`];
        if (c.auto) meta.push('⟳ automatique');
        if (paid) meta.push(c.toAccountId ? 'viré ce mois' : c.auto ? 'retiré ce mois' : 'payé ce mois');
        else if (skipped) meta.push('ignoré ce mois');
        else if (!dueNow || c.auto) { const n = nextDue(c); if (n) meta.push(`prochain : ${fmtDate(n)}`); }
        let btn = '';
        if (paid) btn = `<button class="btn tiny" data-action="charge-unpay" data-id="${esc(c.id)}">Annuler</button>`;
        else if (dueNow) btn = `<button class="btn tiny" data-action="charge-pay" data-id="${esc(c.id)}">${c.toAccountId ? 'Virer' : 'Payer'}${c.auto && !skipped ? ' maintenant' : ''}</button>`;
        return `<div class="item ${paid || skipped || !dueNow ? 'paid' : ''}">
          ${badge(a)}
          <div class="main"><div class="title">${esc(c.label)}</div><div class="meta">${esc(meta.join(' · '))}</div></div>
          <div class="amt">${money(c.amount)}</div>
          <div class="btns">
            ${btn}
            <button class="icon-btn" data-action="charge-edit" data-id="${esc(c.id)}" aria-label="Modifier">✎</button>
          </div>
        </div>`;
      }).join('');
  }

  function renderHistory() {
    const sel = $('#hist-filter'); const cur = sel.value || 'all';
    sel.innerHTML = `<option value="all">Tous les comptes</option>` + state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
    sel.value = state.accounts.some(a => a.id === cur) ? cur : 'all';
    const f = sel.value;

    const msel = $('#hist-month'); const mcur = msel.dataset.init ? msel.value : monthKey();
    msel.dataset.init = '1';
    const months = [...new Set([monthKey(), ...state.movements.map(m => monthKey(m.date))])].sort().reverse();
    msel.innerHTML = `<option value="all">Tous les mois</option>` + months.map(k => `<option value="${k}">${esc(cap(monthLabel(k)))}</option>`).join('');
    msel.value = mcur === 'all' || months.includes(mcur) ? mcur : monthKey();
    const mk = msel.value;

    const list = state.movements
      .filter(m => f === 'all' || m.accountId === f || m.toAccountId === f)
      .filter(m => mk === 'all' || monthKey(m.date) === mk)
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

    $('#hist-summary').innerHTML = mk === 'all' ? '' : monthSummary(mk, f);

    const el = $('#history');
    if (!list.length) { el.innerHTML = `<div class="empty">Aucun mouvement${mk === 'all' ? '' : ' en ' + esc(monthLabel(mk))}.</div>`; $('#hist-more').hidden = true; return; }
    el.innerHTML = list.slice(0, historyLimit).map(m => {
      let amt, cls, where;
      if (m.type === 'transfer') {
        where = `${accName(m.accountId)} → ${accName(m.toAccountId)}`;
        if (f === 'all') { amt = money(m.amount); cls = ''; }
        else { const v = m.toAccountId === f ? m.amount : -m.amount; amt = signed(v); cls = v > 0 ? 'pos' : 'neg'; }
      } else {
        where = accName(m.accountId);
        const v = m.type === 'in' ? m.amount : -m.amount; amt = signed(v); cls = v > 0 ? 'pos' : 'neg';
      }
      const a = acc(m.accountId);
      return `<div class="item">
        ${badge(a)}
        <div class="main"><div class="title">${esc(m.label || (m.type === 'transfer' ? 'Virement' : '—'))}</div>
          <div class="meta">${fmtDate(m.date)} · ${esc(where)}${m.category ? ' · ' + esc(m.category) : ''}</div></div>
        <div class="amt ${cls}">${amt}</div>
        <button class="icon-btn" data-action="move-delete" data-id="${esc(m.id)}" aria-label="Supprimer">🗑</button>
      </div>`;
    }).join('');
    $('#hist-more').hidden = list.length <= historyLimit;
  }

  // Bilan d'un mois : par compte, entrées / sorties (virements compris) et solde en fin de mois
  function monthSummary(key, f) {
    const [y, m] = key.split('-').map(Number);
    const end = `${key}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
    const accounts = state.accounts.filter(a => f === 'all' || a.id === f);
    let ti = 0, to = 0;
    const rows = accounts.map(a => {
      let inc = 0, out = 0;
      for (const mv of state.movements) {
        if (monthKey(mv.date) !== key) continue;
        const v = flowFor(mv, a.id);
        if (v > 0) inc += v; else out -= v;
      }
      ti += inc; to += out;
      return `<tr><td>${esc(a.name)}</td><td class="pos">${money(inc)}</td><td class="neg">${money(out)}</td>
        <td class="${inc - out < 0 ? 'neg' : 'pos'}">${signed(inc - out)}</td><td>${money(balanceAt(a.id, end))}</td></tr>`;
    }).join('');
    const foot = accounts.length > 1 ? `<tfoot><tr><td>Total</td><td>${money(ti)}</td><td>${money(to)}</td><td>${signed(ti - to)}</td><td>${money(accounts.reduce((s, a) => s + balanceAt(a.id, end), 0))}</td></tr></tfoot>` : '';
    return `<div class="card month-sum">
      <div class="title">Bilan ${esc(monthLabel(key))}</div>
      <div class="scroll"><table class="dash">
        <thead><tr><th>Compte</th><th>Entrées</th><th>Sorties</th><th>Variation</th><th>Solde fin de mois</th></tr></thead>
        <tbody>${rows}</tbody>${foot}
      </table></div>
      <p class="hint">Les virements entre comptes sont comptés en entrée sur un compte et en sortie sur l'autre.</p>
    </div>`;
  }

  // ---------- alertes ----------
  function alertValue(al) {
    const b = balance(al.accountId);
    return al.basis === 'disponible' ? b - provisioned(al.accountId) : b;
  }
  function activeAlerts() {
    return state.alerts.filter(al => al.enabled && acc(al.accountId) && alertValue(al) < al.threshold);
  }
  // Déclenche une notification quand un compte passe sous son seuil (une seule fois,
  // puis se réarme quand le compte repasse au-dessus).
  function checkAlerts(persistNow = true) {
    let changed = false;
    for (const al of state.alerts) {
      const below = al.enabled && !!acc(al.accountId) && alertValue(al) < al.threshold;
      if (below && !al.triggered) {
        al.triggered = true; changed = true;
        const what = al.basis === 'disponible' ? 'Disponible' : 'Solde';
        notify(`Alerte ${accName(al.accountId)}`, `${what} : ${money(alertValue(al))}, sous votre seuil de ${money(al.threshold)}.`, al.id);
      } else if (!below && al.triggered) { al.triggered = false; changed = true; }
    }
    if (changed && persistNow) persist();
  }
  function renderAlertBanner() {
    const act = activeAlerts();
    $('#alert-banner').hidden = !act.length;
    $('#alert-banner').innerHTML = act.map(al => `<div>⚠︎ <strong>${esc(accName(al.accountId))}</strong> : ${al.basis === 'disponible' ? 'disponible' : 'solde'} de ${money(alertValue(al))}, sous le seuil de ${money(al.threshold)}</div>`).join('');
  }
  function renderAlerts() {
    const el = $('#alerts');
    const perm = notifPermission();
    $('#btn-notif').hidden = perm !== 'default' || !state.alerts.length;
    if (!state.alerts.length) { el.innerHTML = '<div class="empty">Aucune alerte. Ex. « Revolut sous 100 € ».</div>'; return; }
    el.innerHTML = state.alerts.map(al => {
      const a = acc(al.accountId); const v = alertValue(al); const below = v < al.threshold;
      return `<div class="item ${al.enabled ? '' : 'paid'}">
        ${badge(a)}
        <div class="main"><div class="title">${esc(a ? a.name : '?')} sous ${money(al.threshold)}</div>
          <div class="meta">${al.basis === 'disponible' ? 'Disponible' : 'Solde'} actuel : <span class="${below ? 'neg' : ''}">${money(v)}</span>${al.enabled ? '' : ' · désactivée'}</div></div>
        <div class="btns">
          <button class="btn tiny" data-action="alert-toggle" data-id="${esc(al.id)}">${al.enabled ? 'Désactiver' : 'Activer'}</button>
          <button class="icon-btn" data-action="alert-edit" data-id="${esc(al.id)}" aria-label="Modifier">✎</button>
        </div>
      </div>`;
    }).join('');
    if (perm === 'denied') el.insertAdjacentHTML('beforeend', '<p class="hint">Les notifications sont bloquées : autorisez-les dans les réglages du téléphone ou du navigateur. Les alertes restent affichées en haut de l\'appli.</p>');
  }

  // Notifications : plugin natif dans l'APK, API Notification sur le site.
  const Cap = window.Capacitor;
  const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  function localNotif(method, opts) {
    const P = Cap.Plugins && Cap.Plugins.LocalNotifications;
    if (P && typeof P[method] === 'function') return P[method](opts || {});
    return Cap.nativePromise('LocalNotifications', method, opts || {});
  }
  let nativePerm = 'default';
  function notifPermission() {
    if (isNative) return nativePerm;
    if (!('Notification' in window)) return 'unsupported';
    return Notification.permission;
  }
  async function refreshNativePerm() {
    if (!isNative) return;
    try { const r = await localNotif('checkPermissions'); nativePerm = r.display === 'granted' ? 'granted' : r.display === 'denied' ? 'denied' : 'default'; } catch (e) { nativePerm = 'unsupported'; }
    renderAlerts();
  }
  async function requestNotif() {
    try {
      if (isNative) { const r = await localNotif('requestPermissions'); nativePerm = r.display === 'granted' ? 'granted' : 'denied'; }
      else if ('Notification' in window) await Notification.requestPermission();
    } catch (e) { /* refus */ }
    renderAlerts();
    toast(notifPermission() === 'granted' ? 'Notifications activées' : 'Notifications non autorisées');
  }
  let notifSeq = 0;
  async function notify(title, body, tag) {
    toast(`${title} : ${body}`, true);
    try {
      if (isNative) {
        if (nativePerm !== 'granted') return;
        notifSeq = (notifSeq + 1) % 100000;
        await localNotif('schedule', { notifications: [{ id: (Date.now() % 1000000) * 10 + (notifSeq % 10), title, body }] });
      } else if ('Notification' in window && Notification.permission === 'granted') {
        const opts = { body, tag, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
        const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
        if (reg) await reg.showNotification(title, opts); else new Notification(title, opts);
      }
    } catch (e) { console.warn('Notification impossible', e); }
  }

  function openAlert(id) {
    const dlg = $('#dlg-alert'); const f = $('#form-alert'); f.reset();
    const al = id ? state.alerts.find(x => x.id === id) : null;
    fillAccountSelect(f.accountId, al?.accountId || 'revolut');
    f.threshold.value = al ? al.threshold : ''; f.basis.value = al?.basis || 'solde';
    setOnly(dlg, al ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { state.alerts = state.alerts.filter(x => x.id !== id); save(); return; }
      const v = { accountId: d.accountId, threshold: num(d.threshold), basis: d.basis === 'disponible' ? 'disponible' : 'solde', triggered: false };
      if (al) Object.assign(al, v); else state.alerts.push({ id: uid(), ...v, enabled: true });
      save();
      if (notifPermission() === 'default') requestNotif();
    });
  }

  function renderDashboard() {
    const key = monthKey();
    let tb = 0, tp = 0, tc = 0;
    const rows = state.accounts.map(a => {
      const b = balance(a.id), p = provisioned(a.id), c = upcoming(a.id, key), r = b - p - c;
      tb += b; tp += p; tc += c;
      const sub = [`Solde ${money(b)}`]; if (p) sub.push(`provisions −${money(p)}`);
      if (c > 0) sub.push(`à venir ce mois −${money(c)}`); else if (c < 0) sub.push(`virements à recevoir +${money(-c)}`);
      return `<div class="item">${badge(a)}
        <div class="main"><div class="title">${esc(a.name)}</div><div class="meta">${esc(sub.join(' · '))}</div></div>
        <div class="amt ${r < 0 ? 'neg' : 'pos'}">${money(r)}</div></div>`;
    }).join('');
    const total = tb - tp - tc;
    const { inc, out } = monthFlows(key);
    $('#dashboard').innerHTML = `
      <div class="dash-total">
        <div class="k">Reste réellement disponible (tous comptes)</div>
        <div class="v">${money(total)}</div>
        <div class="s"><span>Soldes ${money(tb)}</span><span>Provisions −${money(tp)}</span><span>Charges à venir ce mois −${money(tc)}</span></div>
      </div>
      <div class="list">${rows}</div>
      <div class="dash-month">
        <div class="stat"><div class="k">Entrées ${esc(monthLabel(key))}</div><div class="v pos">${money(inc)}</div></div>
        <div class="stat"><div class="k">Sorties ${esc(monthLabel(key))}</div><div class="v neg">${money(out)}</div></div>
        <div class="stat"><div class="k">Solde du mois</div><div class="v ${inc - out < 0 ? 'neg' : 'pos'}">${signed(inc - out)}</div></div>
      </div>`;
  }

  function renderDatalists() {
    const labels = [...new Set(state.movements.map(m => m.label).filter(Boolean))].slice(-50);
    const cats = [...new Set([...DEFAULT_CATEGORIES, ...state.movements.map(m => m.category).filter(Boolean)])];
    $('#labels').innerHTML = labels.map(l => `<option value="${esc(l)}">`).join('');
    $('#categories').innerHTML = cats.map(c => `<option value="${esc(c)}">`).join('');
  }

  function fillAccountSelect(select, selected) {
    select.innerHTML = state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
    if (selected) select.value = selected;
  }

  // ---------- dialogues ----------
  function openDialog(dlg, onClose) {
    const form = dlg.querySelector('form');
    const handler = () => {
      dlg.removeEventListener('close', handler);
      if (dlg.returnValue && dlg.returnValue !== 'cancel') onClose(dlg.returnValue, Object.fromEntries(new FormData(form)));
    };
    dlg.returnValue = '';
    dlg.addEventListener('close', handler);
    dlg.showModal();
  }

  function setOnly(dlg, mode) {
    dlg.querySelectorAll('[data-only]').forEach(el => {
      const show = el.dataset.only === mode;
      el.hidden = !show;
      el.querySelectorAll('input,select').forEach(i => { i.disabled = !show; });
    });
  }

  function openMove(type, accountId) {
    const dlg = $('#dlg-move'); const f = $('#form-move'); f.reset();
    f.type.value = type;
    $('#move-title').textContent = type === 'in' ? 'Alimenter un compte' : type === 'out' ? 'Retirer d\'un compte' : 'Virement entre comptes';
    fillAccountSelect(f.accountId, accountId || (type === 'transfer' ? 'lcl' : undefined));
    fillAccountSelect(f.toAccountId, type === 'transfer' ? (state.accounts.find(a => a.id !== f.accountId.value)?.id) : undefined);
    f.label.required = type !== 'transfer';
    f.date.value = today();
    setOnly(dlg, type === 'transfer' ? 'transfer' : 'none');
    openDialog(dlg, (rv, d) => {
      const amount = num(d.amount);
      if (amount <= 0) return toast('Montant invalide');
      if (type === 'transfer' && d.accountId === d.toAccountId) return toast('Choisissez deux comptes différents');
      state.movements.push({
        id: uid(), date: d.date || today(), type, accountId: d.accountId,
        toAccountId: type === 'transfer' ? d.toAccountId : undefined,
        amount, label: (d.label || '').trim() || (type === 'transfer' ? 'Virement' : ''), category: (d.category || '').trim(),
      });
      save(); toast('Mouvement enregistré');
    });
  }

  function openProvision(id) {
    const dlg = $('#dlg-prov'); const f = $('#form-prov'); f.reset();
    const p = id ? state.provisions.find(x => x.id === id) : null;
    fillAccountSelect(f.accountId, p?.accountId || 'lcl');
    f.id.value = p?.id || ''; f.name.value = p?.name || ''; f.target.value = p?.target || ''; f.due.value = p?.due || '';
    setOnly(dlg, p ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') {
        if (!confirm(`Supprimer la provision « ${p.name} » ? Les ${money(p.saved)} redeviennent disponibles.`)) return;
        state.provisions = state.provisions.filter(x => x.id !== id); save(); return;
      }
      if (!d.name.trim()) return;
      if (p) Object.assign(p, { name: d.name.trim(), accountId: d.accountId, target: num(d.target), due: d.due || '' });
      else state.provisions.push({ id: uid(), name: d.name.trim(), accountId: d.accountId, target: num(d.target), saved: 0, due: d.due || '' });
      save();
    });
  }

  function openProvOp(id, op) {
    const p = state.provisions.find(x => x.id === id); if (!p) return;
    const dlg = $('#dlg-provop'); const f = $('#form-provop'); f.reset();
    f.id.value = id; f.op.value = op;
    const titles = { add: `Mettre de côté : ${p.name}`, spend: `Utiliser : ${p.name}`, release: `Libérer : ${p.name}` };
    const hints = {
      add: `L'argent reste sur ${accName(p.accountId)} mais sort du disponible. Disponible actuel : ${money(balance(p.accountId) - provisioned(p.accountId))}.`,
      spend: `Enregistre une sortie sur ${accName(p.accountId)} payée avec la provision (${money(p.saved)} mis de côté).`,
      release: `Remet de l'argent de la provision dans le disponible, sans dépense (${money(p.saved)} mis de côté).`,
    };
    $('#provop-title').textContent = titles[op]; $('#provop-hint').textContent = hints[op];
    if (op === 'add' && p.target > p.saved) f.amount.value = Math.round((p.target - p.saved) * 100) / 100;
    if (op !== 'add') f.amount.value = p.saved || '';
    f.label.value = op === 'spend' ? p.name : '';
    setOnly(dlg, op);
    openDialog(dlg, (rv, d) => {
      const amount = num(d.amount); if (amount <= 0) return toast('Montant invalide');
      if (op === 'add') p.saved = num(p.saved + amount);
      else {
        if (amount > p.saved + 0.001) return toast(`Il n'y a que ${money(p.saved)} dans cette provision`);
        p.saved = num(p.saved - amount);
        if (op === 'spend') state.movements.push({ id: uid(), date: today(), type: 'out', accountId: p.accountId, amount, label: (d.label || p.name).trim(), category: 'Provision' });
      }
      save(); toast(op === 'add' ? 'Mis de côté' : op === 'spend' ? 'Dépense payée par la provision' : 'Provision libérée');
    });
  }

  function openCharge(id) {
    const dlg = $('#dlg-charge'); const f = $('#form-charge'); f.reset();
    const c = id ? state.charges.find(x => x.id === id) : null;
    fillAccountSelect(f.accountId, c?.accountId || 'bourso');
    f.toAccountId.innerHTML = '<option value="">Aucun : simple retrait</option>' + state.accounts.map(a => `<option value="${esc(a.id)}">${esc(a.name)}</option>`).join('');
    f.toAccountId.value = c?.toAccountId || '';
    f.id.value = c?.id || ''; f.label.value = c?.label || ''; f.amount.value = c?.amount ?? '';
    f.day.value = c?.day || new Date().getDate(); f.freq.value = String(c?.freq || 1);
    f.since.value = c?.since || monthKey(); f.auto.checked = c ? c.auto : true;
    setOnly(dlg, c ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { state.charges = state.charges.filter(x => x.id !== id); save(); return; }
      const v = {
        label: d.label.trim(), amount: num(d.amount), accountId: d.accountId,
        day: Math.min(31, Math.max(1, parseInt(d.day, 10) || 1)), freq: +d.freq || 1,
        since: /^\d{4}-\d{2}$/.test(d.since) ? d.since : monthKey(), auto: d.auto === 'on',
        toAccountId: d.toAccountId && d.toAccountId !== d.accountId ? d.toAccountId : '',
      };
      if (d.toAccountId && d.toAccountId === d.accountId) toast('Compte de destination identique : enregistré comme simple retrait');
      if (c) Object.assign(c, v); else state.charges.push({ id: uid(), ...v, paid: {} });
      save(); runAutoCharges();
    });
  }

  function payCharge(id) {
    const c = state.charges.find(x => x.id === id); if (!c) return;
    const key = monthKey();
    c.paid[key] = recordCharge(c, today(), false); save(); toast(`${c.label} ${c.toAccountId ? 'viré' : 'payé'}`);
  }
  function unpayCharge(id) {
    const c = state.charges.find(x => x.id === id); if (!c) return;
    const key = monthKey(); const mid = c.paid[key];
    state.movements = state.movements.filter(m => m.id !== mid);
    // Un retrait automatique annulé est marqué « ignoré » pour ne pas être recréé
    if (c.auto) c.paid[key] = 'skip'; else delete c.paid[key];
    save();
  }

  function deleteMovement(id) {
    const m = state.movements.find(x => x.id === id); if (!m) return;
    if (!confirm(`Supprimer « ${m.label || 'Virement'} » (${money(m.amount)}) ?`)) return;
    state.movements = state.movements.filter(x => x.id !== id);
    for (const c of state.charges) for (const k of Object.keys(c.paid)) if (c.paid[k] === id) { if (c.auto) c.paid[k] = 'skip'; else delete c.paid[k]; }
    save();
  }

  function openMenu() {
    const dlg = $('#dlg-menu');
    $('#acc-settings').innerHTML = state.accounts.map(a => `<div class="acc-set">
        <label>Nom<input name="name_${esc(a.id)}" value="${esc(a.name)}" maxlength="30" required></label>
        <label>Solde de départ (€)<input name="initial_${esc(a.id)}" type="number" step="0.01" inputmode="decimal" value="${a.initial}"></label>
        <label style="grid-column:1/-1">Usage<input name="role_${esc(a.id)}" value="${esc(a.role)}" maxlength="50"></label>
      </div>`).join('');
    openDialog(dlg, (rv, d) => {
      for (const a of state.accounts) {
        a.name = (d['name_' + a.id] || a.name).trim();
        a.role = (d['role_' + a.id] ?? a.role).trim();
        a.initial = num(d['initial_' + a.id]);
      }
      save(); toast('Paramètres enregistrés');
    });
  }

  // ---------- sauvegarde ----------
  function download(name, text, type) {
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function exportJson() {
    download(`mesdepenses-sauvegarde-${today()}.json`, JSON.stringify(state, null, 2), 'application/json');
    toast('Sauvegarde exportée');
  }
  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.accounts)) throw new Error('format');
      if (!confirm('Remplacer toutes les données actuelles par cette sauvegarde ?')) return;
      state = normalize(data); save(); toast('Sauvegarde importée');
    } catch (e) { toast('Fichier de sauvegarde invalide'); }
  }

  // Import Excel : lit la feuille la plus récente « MAJ … » et reprend
  // les « Dépenses mensuelles » (col. A/C) comme charges, et les montants
  // négatifs de la colonne « Dettes » (G/H) comme provisions à constituer.
  // Le fichier est lu dans le navigateur, rien n'est envoyé.
  function loadSheetJs() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
      s.onload = () => resolve(window.XLSX); s.onerror = () => reject(new Error('Lecteur Excel indisponible (connexion requise)'));
      document.head.appendChild(s);
    });
  }
  function guessAccount(label) {
    const l = label.toLowerCase();
    if (/cr[ée]dit|voiture|immo/.test(l)) return 'bourso';
    if (/lcl|imp[oô]t|pension|assurance|copro/.test(l)) return 'lcl';
    return 'revolut';
  }
  async function importXlsx(file) {
    try {
      const XLSX = await loadSheetJs();
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const name = wb.SheetNames.find(n => /^MAJ/i.test(n)) || wb.SheetNames[0];
      const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null });
      const charges = [], provs = [];
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i] || [];
        const la = typeof r[0] === 'string' ? r[0].trim() : '';
        if (/^reste/i.test(la)) break;
        if (la && typeof r[2] === 'number' && r[2] > 0) charges.push({ label: la, amount: num(r[2]) });
      }
      for (let i = 1; i < rows.length; i++) {
        const r = rows[i] || [];
        const lg = typeof r[6] === 'string' ? r[6].trim() : '';
        if (lg && typeof r[7] === 'number' && r[7] < 0) provs.push({ name: lg, target: num(-r[7]) });
      }
      if (!charges.length && !provs.length) return toast('Aucune donnée reconnue dans ce fichier');
      const msg = `Feuille « ${name} » :\n• ${charges.length} charge(s) mensuelle(s)\n• ${provs.length} provision(s) à constituer\n\nLes ajouter ? (les éléments déjà présents avec le même nom sont ignorés)`;
      if (!confirm(msg)) return;
      const haveC = new Set(state.charges.map(c => c.label.toLowerCase()));
      const haveP = new Set(state.provisions.map(p => p.name.toLowerCase()));
      for (const c of charges) if (!haveC.has(c.label.toLowerCase())) state.charges.push({ id: uid(), ...c, accountId: guessAccount(c.label), day: 1, freq: 1, auto: false, since: monthKey(), paid: {} });
      for (const p of provs) if (!haveP.has(p.name.toLowerCase())) state.provisions.push({ id: uid(), ...p, accountId: 'lcl', saved: 0, due: '' });
      save(); toast('Import Excel terminé : vérifiez les comptes associés');
    } catch (e) { toast(e.message || 'Import Excel impossible'); }
  }

  // ---------- événements ----------
  document.addEventListener('click', e => {
    const b = e.target.closest('[data-action]'); if (!b) return;
    const { action, acc: accId, id } = b.dataset;
    switch (action) {
      case 'in': case 'out': return openMove(action, accId);
      case 'transfer': return openMove('transfer');
      case 'new-provision': return openProvision();
      case 'prov-edit': return openProvision(id);
      case 'prov-add': return openProvOp(id, 'add');
      case 'prov-spend': return openProvOp(id, 'spend');
      case 'prov-release': return openProvOp(id, 'release');
      case 'new-charge': return openCharge();
      case 'charge-edit': return openCharge(id);
      case 'charge-pay': return payCharge(id);
      case 'charge-unpay': return unpayCharge(id);
      case 'move-delete': return deleteMovement(id);
      case 'new-alert': return openAlert();
      case 'alert-edit': return openAlert(id);
      case 'alert-toggle': { const al = state.alerts.find(x => x.id === id); if (al) { al.enabled = !al.enabled; al.triggered = false; save(); } return; }
      case 'notif': return requestNotif();
      case 'check-update': return checkUpdate(true);
      case 'apply-update': return applyUpdate();
      case 'install-apk': location.href = b.dataset.url; return;
      case 'export': return exportJson();
      case 'import': return $('#file-json').click();
      case 'import-xlsx': return $('#file-xlsx').click();
      case 'reset':
        if (confirm('Effacer toutes les données de cet appareil ? Pensez à exporter une sauvegarde avant.')) {
          state = blankState(); $('#dlg-menu').close('cancel'); save(); toast('Données effacées');
        }
        return;
    }
  });
  $('#btn-menu').addEventListener('click', openMenu);
  $('#hist-filter').addEventListener('change', () => { historyLimit = HISTORY_PAGE; renderHistory(); });
  $('#hist-month').addEventListener('change', () => { historyLimit = HISTORY_PAGE; renderHistory(); });
  $('#hist-more').addEventListener('click', () => { historyLimit += HISTORY_PAGE; renderHistory(); });
  $('#file-json').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('#dlg-menu').close('cancel'); importJson(f); } });
  $('#file-xlsx').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('#dlg-menu').close('cancel'); importXlsx(f); } });

  // Synchronise si l'app est ouverte dans deux onglets
  window.addEventListener('storage', e => { if (e.key === STORAGE_KEY) { state = load(); render(); } });

  // ---------- PWA (site web uniquement ; inutile dans l'APK) ----------
  if (!isNative && 'serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  let deferredPrompt = null;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; $('#btn-install').hidden = false; });
  $('#btn-install').addEventListener('click', async () => {
    if (!deferredPrompt) return; deferredPrompt.prompt(); await deferredPrompt.userChoice; deferredPrompt = null; $('#btn-install').hidden = true;
  });

  // ---------- mises à jour de l'APK ----------
  // Le contenu de l'appli (HTML/CSS/JS) est mis à jour sans réinstaller :
  // le paquet www.zip de la dernière release GitHub est téléchargé puis
  // appliqué (même origine, donc les données locales sont conservées).
  // Si la release change la partie native (plugins Android), l'appli
  // propose d'installer la nouvelle APK.
  const REPO = 'HamzaBENAZOUZ/MesDepenses';
  const NATIVE_HASH_KEY = 'mesdepenses.nativeHash';
  const upd = { current: '', pending: null, checkedAt: 0, busy: false };
  function updater(method, opts) {
    const P = Cap.Plugins && Cap.Plugins.CapacitorUpdater;
    if (P && typeof P[method] === 'function') return P[method](opts || {});
    return Cap.nativePromise('CapacitorUpdater', method, opts || {});
  }
  function verNum(v) { return String(v || '').replace(/^v/, '').split('.').map(n => parseInt(n, 10) || 0).reduce((a, n) => a * 10000 + n, 0); }
  function showUpdateBanner(html) { const el = $('#update-banner'); el.innerHTML = html; el.hidden = !html; }

  async function initUpdater() {
    if (!isNative) {
      $('#app-version').textContent = 'Site web : se met à jour tout seul à chaque ouverture.';
      document.querySelectorAll('[data-native-only]').forEach(el => { el.hidden = true; });
      return;
    }
    try { await updater('notifyAppReady'); } catch (e) { /* plugin absent (ancienne APK) */ return; }
    try {
      const cur = await updater('current');
      const builtin = !cur.bundle || cur.bundle.version === 'builtin' || cur.bundle.id === 'builtin';
      upd.current = builtin ? cur.native : cur.bundle.version;
      if (builtin) {
        const b = await fetch('build.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
        if (b && b.nativeHash) try { localStorage.setItem(NATIVE_HASH_KEY, b.nativeHash); } catch (e) { /* ignore */ }
      }
    } catch (e) { /* ignore */ }
    $('#app-version').textContent = `Version ${upd.current || '?'}`;
    checkUpdate(false);
  }

  async function checkUpdate(manual) {
    if (!isNative || upd.busy) return;
    if (!manual && Date.now() - upd.checkedAt < 3600e3) return;
    upd.busy = true; upd.checkedAt = Date.now();
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error('GitHub injoignable');
      const rel = await res.json();
      const m = /<!--\s*meta\s*(\{[\s\S]*?\})\s*-->/.exec(rel.body || '');
      const meta = m ? JSON.parse(m[1]) : null;
      const asset = name => (rel.assets || []).find(a => a.name === name);
      const latest = (meta && meta.version) || String(rel.tag_name || '').replace(/^v/, '');
      if (!latest || verNum(latest) <= verNum(upd.current)) {
        if (manual) toast(`Vous avez la dernière version (${upd.current})`);
        return;
      }
      let myNative = null; try { myNative = localStorage.getItem(NATIVE_HASH_KEY); } catch (e) { /* ignore */ }
      const apk = asset('MesDepenses.apk'); const zip = asset('www.zip');
      if (!meta || !zip || (myNative && meta.nativeHash !== myNative)) {
        // Mise à jour native : il faut installer la nouvelle APK
        if (apk) showUpdateBanner(`🆕 Version ${esc(latest)} disponible (mise à jour complète). <button class="btn small primary" data-action="install-apk" data-url="${esc(apk.browser_download_url)}">Installer</button>`);
        return;
      }
      if (upd.pending && upd.pending.version === latest) { showReady(); return; }
      showUpdateBanner(`⬇︎ Téléchargement de la version ${esc(latest)}…`);
      const bundle = await updater('download', { url: zip.browser_download_url, version: latest, checksum: meta.sha256 || undefined });
      await updater('next', { id: bundle.id });
      upd.pending = bundle; showReady();
    } catch (e) {
      showUpdateBanner('');
      if (manual) toast('Vérification impossible : ' + (e.message || 'erreur réseau'));
    } finally { upd.busy = false; }
  }
  function showReady() {
    showUpdateBanner(`✅ Version ${esc(upd.pending.version)} prête : elle s'appliquera au prochain lancement. <button class="btn small primary" data-action="apply-update">Redémarrer maintenant</button>`);
  }
  async function applyUpdate() {
    if (!upd.pending) return;
    persist();
    try { await updater('set', { id: upd.pending.id }); } catch (e) { toast('Impossible d\'appliquer la mise à jour'); }
  }

  render();
  runAutoCharges();
  checkAlerts();
  initUpdater();
  refreshNativePerm();
  // Au retour sur l'appli (téléphone en veille, onglet en arrière-plan)
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { state = load(); runAutoCharges(); checkAlerts(); render(); checkUpdate(false); } });
})();
