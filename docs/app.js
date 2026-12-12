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
    budgets: [],     // {id, category, limit} : plafond mensuel de dépenses par catégorie
    // Projets (onglet Projets), indépendants des soldes des comptes.
    // budget / estimated / final valent null tant qu'ils ne sont pas renseignés.
    // advance = somme des paiements (gardé dans les données pour les anciennes versions et l'export).
    projects: [],    // {id, name, note, currency:'EUR'|'MAD'|…, archived, cashMoves: [{id, date, amount (+ apport / − retrait), note}] (cash du projet ; les paiements cochés « cash » y puisent), items: [{id, label, budget, estimated, advance, final, payments: [{id, date, amount, note}]}], contacts: [{id, name, role, phone, email, note}]}
    meta: { lastBackup: '' },
  });
  const SCHEMA_VERSION = 3;

  let state = load();
  let historyLimit = HISTORY_PAGE;

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw);
        // Avant toute migration, on garde une copie intacte des données
        if ((data.version || 1) < SCHEMA_VERSION) {
          try { localStorage.setItem(`${STORAGE_KEY}.avant-v${SCHEMA_VERSION}`, raw); } catch (e) { /* ignore */ }
        }
        return normalize(data);
      }
    } catch (e) { console.warn('Lecture impossible', e); }
    return blankState();
  }

  function normalize(s) {
    const base = blankState();
    if (!s || typeof s !== 'object') return base;
    const accounts = Array.isArray(s.accounts) && s.accounts.length ? s.accounts : base.accounts;
    return {
      version: SCHEMA_VERSION,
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
        day: Math.min(31, Math.max(1, parseInt(c.day, 10) || 1)), freq: [0, 1, 2, 3, 6, 12].includes(+c.freq) ? +c.freq : 1,
        auto: !!c.auto, since: /^\d{4}-\d{2}$/.test(c.since) ? c.since : monthKey(),
        toAccountId: c.toAccountId && c.toAccountId !== c.accountId ? String(c.toAccountId) : '',
        kind: ['in', 'out', 'transfer'].includes(c.kind) ? c.kind : (c.toAccountId && c.toAccountId !== c.accountId ? 'transfer' : 'out'),
      })).map(c => (c.kind === 'transfer' && !c.toAccountId ? { ...c, kind: 'out' } : c.kind !== 'transfer' ? { ...c, toAccountId: '' } : c)),
      alerts: (Array.isArray(s.alerts) ? s.alerts : []).map(a => ({
        id: String(a.id || uid()), accountId: String(a.accountId), threshold: num(a.threshold),
        basis: a.basis === 'disponible' ? 'disponible' : 'solde', enabled: a.enabled !== false, triggered: !!a.triggered,
      })),
      budgets: (Array.isArray(s.budgets) ? s.budgets : []).map(b => ({
        id: String(b.id || uid()), category: String(b.category || '').trim(), limit: num(b.limit),
      })).filter(b => b.category),
      projects: (Array.isArray(s.projects) ? s.projects : []).map(p => ({
        id: String(p.id || uid()), name: String(p.name || 'Projet'), note: String(p.note || ''),
        currency: /^[A-Z]{3}$/.test(p.currency) ? p.currency : 'EUR', archived: !!p.archived,
        // Cash du projet : mouvements (apports +, retraits −). Ancien champ cash (v1.0.47) → un apport de départ
        cashMoves: Array.isArray(p.cashMoves) ? normCashMoves(p.cashMoves)
          : optNum(p.cash) ? [{ id: uid(), date: today(), amount: optNum(p.cash), note: 'Cash de départ' }] : [],
        items: (Array.isArray(p.items) ? p.items : []).map(i => withPayments({
          id: String(i.id || uid()), label: String(i.label || ''),
          budget: optNum(i.budget), estimated: optNum(i.estimated), final: optNum(i.final),
          // Anciennes données sans détail : l'avance devient un paiement daté du jour de la migration
          payments: Array.isArray(i.payments) ? normPayments(i.payments)
            : Math.abs(num(i.advance)) > 0 ? [{ id: uid(), date: today(), amount: Math.abs(num(i.advance)), note: '' }] : [],
        })),
        contacts: (Array.isArray(p.contacts) ? p.contacts : []).map(c => ({
          id: String(c.id || uid()), name: String(c.name || '').trim(), role: String(c.role || '').trim(),
          phone: String(c.phone || '').trim(), email: String(c.email || '').trim(), note: String(c.note || '').trim(),
        })).filter(c => c.name || c.phone || c.email),
      })),
      meta: { lastBackup: s.meta && s.meta.lastBackup ? String(s.meta.lastBackup) : '' },
    };
  }

  function normPayments(list) {
    return list.map(x => ({
      id: String(x.id || uid()), date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : today(),
      amount: Math.abs(num(x.amount)), note: String(x.note || '').trim(), cash: !!x.cash,
    })).filter(x => x.amount > 0).sort((a, b) => a.date.localeCompare(b.date));
  }
  function normCashMoves(list) {
    return list.map(x => ({
      id: String(x.id || uid()), date: /^\d{4}-\d{2}-\d{2}$/.test(x.date) ? x.date : today(),
      amount: num(x.amount), note: String(x.note || '').trim(),
    })).filter(x => x.amount !== 0).sort((a, b) => a.date.localeCompare(b.date));
  }
  // Recalcule l'avance d'une dépense de projet à partir de ses paiements
  function withPayments(i) { i.advance = num(i.payments.reduce((s, x) => s + x.amount, 0)); return i; }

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
  // Montant facultatif : null si non renseigné (différent de 0 €)
  function optNum(v) { return v === null || v === undefined || String(v).trim() === '' ? null : Math.abs(num(v)); }
  function today() { const d = new Date(); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function monthKey(date) { return (date || today()).slice(0, 7); }
  const eur = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  function money(n) { return eur.format(n); }
  function signed(n) { return n > 0 ? '+' + eur.format(n) : n < 0 ? spent(-n) : eur.format(n); }
  // Montant de dépense : affiché en orange avec un signe moins devant.
  function spent(n) { return '−' + eur.format(Math.abs(n)); }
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
  // Solde au jour J : les opérations datées après aujourd'hui ne sont pas encore passées
  // (elles comptent dans « à venir » et dans la fin de mois prévue).
  function balance(accountId) { return balanceAt(accountId, today()); }
  function provisioned(accountId) {
    return state.provisions.filter(p => p.accountId === accountId).reduce((s, p) => s + p.saved, 0);
  }
  // Montant net qui va encore sortir du compte ce mois-ci (retraits et virements
  // programmés pas encore passés). Négatif si le compte va surtout recevoir.
  function upcoming(accountId, key = monthKey()) {
    let s = 0;
    for (const c of state.charges) {
      if (!isDueMonth(c, key) || key in c.paid) continue;
      if (c.kind === 'in') continue; // les revenus à venir ne sont pas comptés comme disponibles (voir Projection)
      if (c.accountId === accountId) s += c.amount;
      if (c.kind === 'transfer' && c.toAccountId === accountId) s -= c.amount;
    }
    if (key === monthKey()) {
      const t = today(), last = endOfMonth(key);
      for (const m of state.movements) {
        if (m.date <= t || m.date > last || m.type === 'in') continue;
        if (m.accountId === accountId) s += m.amount;
        if (m.type === 'transfer' && m.toAccountId === accountId) s -= m.amount;
      }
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
  const FREQ_LABEL = { 0: 'une seule fois', 1: 'chaque mois', 2: 'tous les 2 mois', 3: 'chaque trimestre', 6: 'chaque semestre', 12: 'chaque année' };
  function monthIndex(key) { const [y, m] = key.split('-').map(Number); return y * 12 + (m - 1); }
  function keyFromIndex(i) { return `${Math.floor(i / 12)}-${String(i % 12 + 1).padStart(2, '0')}`; }
  function isDueMonth(c, key) {
    const d = monthIndex(key) - monthIndex(c.since);
    return c.freq === 0 ? d === 0 : d >= 0 && d % c.freq === 0;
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
    if (c.kind === 'transfer') state.movements.push({ id, date, type: 'transfer', accountId: c.accountId, toAccountId: c.toAccountId, amount: c.amount, label: c.label, category: auto ? 'Virement programmé' : 'Virement' });
    else if (c.kind === 'in') state.movements.push({ id, date, type: 'in', accountId: c.accountId, amount: c.amount, label: c.label, category: c.category || 'Revenu' });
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
    renderAlertBanner(); renderBackupBanner(); renderAccounts(); renderProvisions(); renderCharges(); renderBudgets(); renderAlerts(); renderHistory(); renderAnalyses(); renderDashboard(); renderDatalists(); renderProjects();
    if (openAccountId && $('#dlg-account').open) renderAccountDetail();
    if (openProjectId && $('#dlg-project').open) renderProjectDetail();
  }

  function renderAccounts() {
    $('#accounts').innerHTML = state.accounts.map(a => {
      const b = balance(a.id), p = provisioned(a.id), avail = b - p, eom = endOfMonthFor(a.id);
      return `<article class="card acc" style="--acc:${esc(a.color)}" data-action="account-open" data-acc="${esc(a.id)}" tabindex="0" role="button" aria-label="Voir le détail du compte ${esc(a.name)}">
        <div class="acc-head">${badge(a, 'lg')}<div><div class="name">${esc(a.name)}</div>
        <div class="role">${esc(a.role)}</div></div></div>
        <div class="bal-k">Solde aujourd'hui</div>
        <div class="bal ${b < 0 ? 'neg' : ''}">${money(b)}</div>
        <div class="avail-row">
          <div><span class="k">Disponible</span><strong class="${avail < 0 ? 'neg' : ''}">${money(avail)}</strong></div>
          <div><span class="k">Fin du mois</span><strong class="${eom < 0 ? 'neg' : ''}">${money(eom)}</strong></div>
        </div>${p ? `<div class="avail">dont ${money(p)} en provisions</div>` : ''}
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
    const due = state.charges.filter(c => isDueMonth(c, key) && c.kind === 'out');
    const total = due.reduce((s, c) => s + c.amount, 0);
    const left = due.filter(c => !(key in c.paid)).reduce((s, c) => s + c.amount, 0);
    el.innerHTML = `<div class="meta hint">${esc(monthLabel(key))} : ${money(total)} au total, <strong>${money(left)}</strong> restant à payer</div>` +
      state.charges.map(c => {
        const a = acc(c.accountId);
        const dueNow = isDueMonth(c, key);
        const st = c.paid[key];
        const paid = dueNow && st && st !== 'skip', skipped = st === 'skip';
        const meta = [c.kind === 'transfer' ? `${accName(c.accountId)} → ${accName(c.toAccountId)}` : (c.kind === 'in' ? `Entrée sur ${a ? a.name : '?'}` : (a ? a.name : '?')), c.freq === 0 ? `le ${fmtDate(dueDate(c, c.since))}, une seule fois` : `le ${c.day} ${FREQ_LABEL[c.freq]}`];
        const onceDone = c.freq === 0 && !dueNow && c.paid[c.since] && c.paid[c.since] !== 'skip';
        if (c.auto) meta.push('⟳ automatique');
        if (onceDone) meta.push('effectué');
        if (paid) meta.push(c.kind === 'transfer' ? 'viré ce mois' : c.kind === 'in' ? 'reçu ce mois' : c.auto ? 'retiré ce mois' : 'payé ce mois');
        else if (skipped) meta.push('ignoré ce mois');
        else if (c.freq !== 0 && (!dueNow || c.auto)) { const n = nextDue(c); if (n) meta.push(`prochain : ${fmtDate(n)}`); }
        let btn = '';
        if (paid) btn = `<button class="btn tiny" data-action="charge-unpay" data-id="${esc(c.id)}">Annuler</button>`;
        else if (dueNow) btn = `<button class="btn tiny" data-action="charge-pay" data-id="${esc(c.id)}">${c.kind === 'transfer' ? 'Virer' : c.kind === 'in' ? 'Encaisser' : 'Payer'}${c.auto && !skipped ? ' maintenant' : ''}</button>`;
        return `<div class="item ${paid || skipped || !dueNow ? 'paid' : ''}">
          ${badge(a)}
          <div class="main"><div class="title">${esc(c.label)}</div><div class="meta">${esc(meta.join(' · '))}</div></div>
          <div class="amt ${c.kind === 'in' ? 'pos' : c.kind === 'out' ? 'out' : ''}">${c.kind === 'in' ? '+' + money(c.amount) : c.kind === 'out' ? spent(c.amount) : money(c.amount)}</div>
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
      .filter(m => !searchQ || norm(`${m.label} ${m.category} ${accName(m.accountId)} ${m.toAccountId ? accName(m.toAccountId) : ''} ${m.amount} ${fmtDate(m.date)}`).includes(searchQ))
      .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

    $('#hist-summary').innerHTML = mk === 'all' || searchQ ? '' : monthSummary(mk, f);

    const el = $('#history');
    if (!list.length) { el.innerHTML = `<div class="empty">Aucun mouvement${searchQ ? ' ne correspond à la recherche' : ''}${mk === 'all' ? '' : ' en ' + esc(monthLabel(mk))}.</div>`; $('#hist-more').hidden = true; return; }
    el.innerHTML = list.slice(0, historyLimit).map(m => movementItem(m, f)).join('');
    $('#hist-more').hidden = list.length <= historyLimit;
  }

  // Une ligne d'opération ; f = compte du point de vue duquel on affiche (ou 'all')
  function movementItem(m, f) {
      let amt, cls, where;
      if (m.type === 'transfer') {
        where = `${accName(m.accountId)} → ${accName(m.toAccountId)}`;
        if (f === 'all') { amt = money(m.amount); cls = ''; }
        else { const v = m.toAccountId === f ? m.amount : -m.amount; amt = signed(v); cls = v > 0 ? 'pos' : 'out'; }
      } else {
        where = accName(m.accountId);
        const v = m.type === 'in' ? m.amount : -m.amount; amt = signed(v); cls = v > 0 ? 'pos' : 'out';
      }
      const a = acc(m.accountId);
      return `<div class="item">
        ${badge(a)}
        <div class="main"><div class="title">${esc(m.label || (m.type === 'transfer' ? 'Virement' : '—'))}</div>
          <div class="meta">${fmtDate(m.date)}${m.date > today() ? ' · <span class="late">à venir</span>' : ''} · ${esc(where)}${m.category ? ' · ' + esc(m.category) : ''}</div></div>
        <div class="amt ${cls}">${amt}</div>
        <button class="icon-btn" data-action="move-edit" data-id="${esc(m.id)}" aria-label="Modifier">✎</button>
        <button class="icon-btn" data-action="move-delete" data-id="${esc(m.id)}" aria-label="Supprimer">🗑</button>
      </div>`;
}

  let searchQ = '';
  function norm(t) { return String(t).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }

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
      return `<tr><td>${esc(a.name)}</td><td class="pos">${money(inc)}</td><td class="out">${out ? spent(out) : money(0)}</td>
        <td class="${inc - out < 0 ? 'neg' : 'pos'}">${signed(inc - out)}</td><td>${money(balanceAt(a.id, end))}</td></tr>`;
    }).join('');
    const foot = accounts.length > 1 ? `<tfoot><tr><td>Total</td><td>${money(ti)}</td><td class="out">${to ? spent(to) : money(0)}</td><td>${signed(ti - to)}</td><td>${money(accounts.reduce((s, a) => s + balanceAt(a.id, end), 0))}</td></tr></tfoot>` : '';
    return `<div class="card month-sum">
      <div class="title">Bilan ${esc(monthLabel(key))}</div>
      <div class="scroll"><table class="dash">
        <thead><tr><th>Compte</th><th>Entrées</th><th>Sorties</th><th>Variation</th><th>Solde fin de mois</th></tr></thead>
        <tbody>${rows}</tbody>${foot}
      </table></div>
      <p class="hint">Les virements entre comptes sont comptés en entrée sur un compte et en sortie sur l'autre.</p>
    </div>`;
  }

  // ---------- fiche d'un compte ----------
  let openAccountId = null;
  // Prochaines occurrences des mouvements programmés touchant ce compte
  function plannedFor(accountId, months = 1) {
    const out = []; const t = today(); const cur = monthIndex(monthKey());
    for (const c of state.charges) {
      if (c.accountId !== accountId && c.toAccountId !== accountId) continue;
      for (let i = cur; i <= cur + months; i++) {
        const k = keyFromIndex(i);
        if (!isDueMonth(c, k) || k in c.paid) continue;
        const date = dueDate(c, k);
        let v = c.kind === 'in' ? c.amount : -c.amount;
        if (c.kind === 'transfer' && c.toAccountId === accountId) v = c.amount;
        out.push({ c, date, v, late: date < t });
      }
    }
    return out.sort((x, y) => x.date.localeCompare(y.date));
  }
  // Situation d'un compte au jour J pour le mois en cours :
  // solde au 1er + encaissé − dépensé à date = solde aujourd'hui,
  // + ce qui reste prévu (mouvements saisis à date future et opérations programmées non passées) = fin de mois.
  // Sans accountId : tous comptes, les virements entre comptes sont ignorés (ils s'annulent).
  function dayView(accountId) {
    const t = today(), k = monthKey(), first = `${k}-01`, last = endOfMonth(k);
    const ids = accountId ? [accountId] : state.accounts.map(a => a.id);
    let start = 0, inc = 0, out = 0, pin = 0, pout = 0;
    for (const id of ids) { const a = acc(id); start += a ? a.initial : 0; }
    for (const m of state.movements) {
      if (!accountId && m.type === 'transfer') continue;
      const v = accountId ? flowFor(m, accountId) : (m.type === 'in' ? m.amount : m.type === 'out' ? -m.amount : 0);
      if (!v) continue;
      if (m.date < first) start += v;
      else if (m.date <= t) { if (v > 0) inc += v; else out -= v; }
      else if (m.date <= last) { if (v > 0) pin += v; else pout -= v; }
    }
    for (const id of ids) {
      for (const x of plannedFor(id, 0)) {
        if (monthKey(x.date) !== k) continue;
        if (!accountId && x.c.kind === 'transfer') continue;
        if (x.v > 0) pin += x.v; else pout -= x.v;
      }
    }
    const r = v => Math.round(v * 100) / 100;
    const now = r(start + inc - out);
    return { start: r(start), inc: r(inc), out: r(out), now, pin: r(pin), pout: r(pout), eom: r(now + pin - pout) };
  }
  // Solde prévu en fin de mois : solde au jour J + ce qui reste prévu d'ici la fin du mois
  function endOfMonthFor(accountId) { return dayView(accountId).eom; }
  function openAccount(id) {
    openAccountId = id; renderAccountDetail();
    const dlg = $('#dlg-account');
    if (!dlg.open) {
      openLayer(dlg); dlg.scrollTop = 0;
      // Entrée d'historique : le bouton retour d'Android ferme la fiche au lieu de quitter l'appli
      try { history.pushState({ fiche: true }, ''); } catch (e) { /* ignore */ }
    }
  }
  function renderAccountDetail() {
    const a = acc(openAccountId); if (!a) return;
    const b = balance(a.id), p = provisioned(a.id);
    const planned = plannedFor(a.id);
    const after = endOfMonthFor(a.id);
    const recent = state.movements.filter(m => m.accountId === a.id || m.toAccountId === a.id)
      .sort((x, y) => y.date.localeCompare(x.date) || y.id.localeCompare(x.id)).slice(0, 10);
    const provs = state.provisions.filter(x => x.accountId === a.id && x.saved > 0);
    $('#account-detail').innerHTML = `
      <div class="acc-head">${badge(a, 'lg')}<div><h3>${esc(a.name)}</h3><div class="role">${esc(a.role)}</div></div></div>
      <div class="detail-stats">
        <div class="stat"><div class="k">Solde aujourd'hui</div><div class="v ${b < 0 ? 'neg' : ''}">${money(b)}</div></div>
        <div class="stat"><div class="k">Disponible</div><div class="v ${b - p < 0 ? 'neg' : ''}">${money(b - p)}</div></div>
        <div class="stat"><div class="k">Fin du mois</div><div class="v ${after < 0 ? 'neg' : ''}">${money(after)}</div></div>
      </div>
      <div class="row">
        <button class="btn in" data-action="in" data-acc="${esc(a.id)}">+ Alimenter</button>
        <button class="btn out" data-action="out" data-acc="${esc(a.id)}">− Retirer</button>
      </div>
      <h4>Dernières opérations</h4>
      <div class="list">${recent.length ? recent.map(m => movementItem(m, a.id)).join('') : '<div class="empty">Aucune opération pour l\'instant.</div>'}</div>
      <h4>Opérations prévues</h4>
      ${planned.length ? [monthKey(), keyFromIndex(monthIndex(monthKey()) + 1)].map((k, i) => {
        const xs = planned.filter(x => monthKey(x.date) === k);
        const net = xs.reduce((t, x) => t + x.v, 0);
        return `<div class="plan-month"><span>${i ? 'Mois prochain' : 'Ce mois-ci'} · ${esc(monthLabel(k))}</span>${xs.length ? `<strong class="${net < 0 ? 'out' : net > 0 ? 'pos' : ''}">${signed(net)}</strong>` : ''}</div>
      <div class="list">${xs.length ? xs.map(x => `<div class="item">
          <span class="when ${x.late ? 'late' : ''}">${fmtDate(x.date).slice(0, 5)}</span>
          <div class="main"><div class="title">${esc(x.c.label)}</div>
            <div class="meta">${x.c.kind === 'transfer' ? esc(`${accName(x.c.accountId)} → ${accName(x.c.toAccountId)}`) : x.c.kind === 'in' ? 'Entrée' : 'Retrait'}${x.c.auto ? ' · ⟳ automatique' : ''}${x.late ? ' · en retard' : ''}</div></div>
          <div class="amt ${x.v < 0 ? 'out' : 'pos'}">${signed(x.v)}</div>
        </div>`).join('') : `<div class="empty">Rien de prévu ${i ? 'le mois prochain' : 'd\'ici la fin du mois'}.</div>`}</div>`;
      }).join('') : '<div class="list"><div class="empty">Aucune opération prévue. Ajoutez-en avec « + Programmer ».</div></div>'}
      ${provs.length ? `<h4>Provisions sur ce compte</h4><div class="list">${provs.map(x => `<div class="item"><div class="main"><div class="title">${esc(x.name)}</div></div><div class="amt">${money(x.saved)}</div></div>`).join('')}</div>` : ''}
      <button class="btn ghost full" data-action="account-history" data-acc="${esc(a.id)}">Voir tout l'historique de ${esc(a.name)}</button>`;
  }

  // ---------- budgets ----------
  function spentIn(category, key = monthKey()) {
    const c = norm(category); let s = 0;
    for (const m of state.movements) if (m.type === 'out' && monthKey(m.date) === key && norm(m.category) === c) s += m.amount;
    return Math.round(s * 100) / 100;
  }
  function renderBudgets() {
    const el = $('#budgets'); const key = monthKey();
    if (!state.budgets.length) { el.innerHTML = '<div class="empty">Aucun budget. Ex. « Courses : 400 € par mois ». Les dépenses sont comptées selon leur catégorie.</div>'; return; }
    const [y, mo] = key.split('-').map(Number);
    const days = new Date(y, mo, 0).getDate(), day = new Date().getDate();
    el.innerHTML = state.budgets.map(b => {
      const spent = spentIn(b.category, key), left = b.limit - spent;
      const pct = b.limit > 0 ? Math.min(100, Math.round(spent / b.limit * 100)) : 100;
      const pace = b.limit > 0 ? spent / b.limit > day / days + 0.1 : false; // dépense plus vite que le mois n'avance
      const cls = left < 0 ? 'over' : pace ? 'warn' : '';
      const state_ = left < 0 ? `⚠︎ dépassé de ${money(-left)}` : pace ? `reste ${money(left)} · rythme élevé` : `reste ${money(left)}`;
      return `<div class="item prov budget ${cls}">
        <div class="main">
          <div class="title">${esc(b.category)}</div>
          <div class="meta">${money(spent)} / ${money(b.limit)} · ${esc(state_)}</div>
          <div class="bar" role="img" aria-label="${pct} % du budget utilisé"><span style="width:${pct}%"></span><i style="left:${Math.round(day / days * 100)}%" title="Aujourd'hui"></i></div>
        </div>
        <button class="icon-btn" data-action="budget-edit" data-id="${esc(b.id)}" aria-label="Modifier">✎</button>
      </div>`;
    }).join('');
  }
  function openBudget(id) {
    const dlg = $('#dlg-budget'); const f = $('#form-budget'); f.reset();
    const b = id ? state.budgets.find(x => x.id === id) : null;
    f.category.value = b?.category || ''; f.limit.value = b?.limit ?? '';
    setOnly(dlg, b ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { state.budgets = state.budgets.filter(x => x.id !== id); save(); return; }
      const v = { category: d.category.trim(), limit: num(d.limit) };
      if (!v.category) return;
      if (b) Object.assign(b, v); else state.budgets.push({ id: uid(), ...v });
      save();
    }, { editing: !!b, what: () => `le budget « ${b.category} »` });
  }

  // ---------- projets ----------
  // Coût retenu d'une dépense : le coût final s'il est connu (facture),
  // sinon le coût estimé (devis). Reste à payer = coût retenu − avance.
  function validCur(c) { return CURRENCIES.some(([k]) => k === c) ? c : 'EUR'; }
  function curName(c) { return (CURRENCIES.find(([k]) => k === c)?.[1] || c).replace(/ \(.*\)$/, ''); }
  // Devise proposée pour un nouveau projet : celle du dernier projet créé
  function lastCurrency() { return state.projects.length ? state.projects[state.projects.length - 1].currency : 'EUR'; }
  // Coût retenu : final, sinon estimé, sinon budget (une dépense seulement budgétée compte déjà dans ce qu'il faut prévoir)
  function itemCost(i) { return i.final ?? i.estimated ?? i.budget; }
  function itemCalc(i) {
    const cost = itemCost(i);
    const diff = cost === null ? 0 : num(cost - i.advance);
    return {
      cost, remaining: cost === null ? null : Math.max(0, diff),
      overpaid: diff < 0 ? -diff : 0,                       // avance supérieure au coût
      overBudget: i.budget !== null && cost !== null && cost > i.budget ? num(cost - i.budget) : 0,
      basis: i.final !== null ? 'final' : i.estimated !== null ? 'estimé' : i.budget !== null ? 'budget' : '',
    };
  }
  function projectTotals(p) {
    // budgetedCost : coût des seules dépenses qui ont un budget, pour comparer ce qui est comparable
    const t = { budget: 0, budgetedCost: 0, estimated: 0, advance: 0, final: 0, cost: 0, remaining: 0, hasBudget: false, n: p.items.length };
    for (const i of p.items) {
      const c = itemCalc(i);
      if (i.budget !== null) { t.budget += i.budget; t.budgetedCost += c.cost ?? 0; t.hasBudget = true; }
      t.estimated += i.estimated ?? 0; t.final += i.final ?? 0; t.advance += i.advance;
      t.cost += c.cost ?? 0; t.remaining += c.remaining ?? 0;
    }
    for (const k of ['budget', 'budgetedCost', 'estimated', 'advance', 'final', 'cost', 'remaining']) t[k] = num(t[k]);
    // Cash du projet : apports − retraits − paiements pris sur le cash. Reste à prévoir = reste à payer − cash disponible.
    t.cashIn = num(p.cashMoves.reduce((s, x) => s + x.amount, 0));
    t.cashPaid = num(p.items.reduce((s, i) => s + i.payments.reduce((s2, x) => s2 + (x.cash ? x.amount : 0), 0), 0));
    t.cash = num(t.cashIn - t.cashPaid);
    t.hasCash = p.cashMoves.length > 0 || t.cashPaid > 0;
    t.toPlan = num(Math.max(0, t.remaining - Math.max(0, t.cash)));   // ce qu'il faut encore trouver
    t.surplus = num(Math.max(0, t.cash - t.remaining));               // cash en trop par rapport au reste à payer
    t.paidPct = t.cost > 0 ? Math.min(100, Math.round(t.advance / t.cost * 100)) : 0;
    t.overBudget = t.hasBudget && t.budgetedCost > t.budget ? num(t.budgetedCost - t.budget) : 0;
    return t;
  }
  // Devises proposées pour les projets (code ISO 4217)
  const CURRENCIES = [
    ['EUR', 'Euro (€)'], ['MAD', 'Dirham marocain (DH)'], ['USD', 'Dollar américain ($)'], ['GBP', 'Livre sterling (£)'],
    ['CHF', 'Franc suisse'], ['CAD', 'Dollar canadien'], ['DZD', 'Dinar algérien'], ['TND', 'Dinar tunisien'],
    ['AED', 'Dirham des Émirats'], ['SAR', 'Riyal saoudien'], ['TRY', 'Livre turque'], ['XOF', 'Franc CFA (BCEAO)'],
    ['JPY', 'Yen japonais'],
  ];
  const curFmt = {};
  // Projets : sans centimes quand le montant est rond (gros montants plus lisibles)
  function moneyIn(v, cur = 'EUR') {
    const k = cur + (Number.isInteger(v) ? '0' : '');
    try { curFmt[k] ??= new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur, ...(Number.isInteger(v) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }); return curFmt[k].format(v).replace(/\u00a0(?=\D+$)/, ' '); } // peut passer à la ligne avant la devise
    catch (e) { return `${eur.format(v).replace('€', '').trim()} ${cur}`; }
  }
  function curSymbol(cur) {
    try { return new Intl.NumberFormat('fr-FR', { style: 'currency', currency: cur }).formatToParts(0).find(x => x.type === 'currency').value; } catch (e) { return cur; }
  }
  // m / optM : montant dans la devise du projet en cours d'affichage
  let projCur = 'EUR';
  function m(v) { return moneyIn(v, projCur); }
  function optM(v) { return v === null ? '—' : m(v); }

  let currentTab = 'banques';
  function setTab(tab, remember = true) {
    currentTab = tab === 'projets' ? 'projets' : 'banques';
    document.querySelectorAll('.tabs .tab, .bottom-nav .bn[data-tab]').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === currentTab)));
    $('#view-banques').hidden = currentTab !== 'banques';
    $('#view-projets').hidden = currentTab !== 'projets';
    if (remember) try { localStorage.setItem('mesdepenses.tab', currentTab); } catch (e) { /* ignore */ }
  }

  let showArchived = false;
  function renderProjects() {
    const el = $('#projects');
    const tot = $('#projects-total');
    const active = state.projects.filter(p => !p.archived);
    const archived = state.projects.filter(p => p.archived);
    // Totaux : projets en cours seulement. Un total par devise : on n'additionne jamais des euros et des dirhams
    const all = active.map(projectTotals);
    const curs = [...new Set(active.map(p => p.currency))];
    tot.innerHTML = active.length > 1 ? curs.map(cur => {
      const ts = all.filter((t, n) => active[n].currency === cur);
      if (ts.length < 2 && curs.length === 1) return '';
      const sum = k => num(ts.reduce((s, t) => s + t[k], 0));
      return `<div class="dash-total proj-total">
        <div class="k">Reste à payer, ${curs.length > 1 ? `projets en ${esc(cur)}` : 'projets en cours'}</div><div class="v">${moneyIn(sum('remaining'), cur)}</div>
        <div class="s"><span>Coût prévu ${moneyIn(sum('cost'), cur)}</span><span>Déjà avancé ${moneyIn(sum('advance'), cur)}</span></div>
        <div class="s day-grid"><span>Cash disponible ${moneyIn(sum('cash'), cur)}</span><span>Reste à prévoir ${moneyIn(sum('toPlan'), cur)}</span></div>
      </div>`;
    }).join('') : '';
    const list = active.length ? active.map((p, n) => projectCard(p, all[n])).join('')
      : `<div class="empty">${archived.length ? 'Aucun projet en cours.' : 'Aucun projet. Ex. « Travaux cuisine », « Mariage », « Voyage Japon ».'}</div>`;
    const arch = archived.length ? `<button class="btn ghost full" data-action="toggle-archived" aria-expanded="${showArchived}">${showArchived ? '▾' : '▸'} Projets archivés (${archived.length})</button>
      ${showArchived ? archived.map(p => projectCard(p, projectTotals(p))).join('') : ''}` : '';
    el.innerHTML = list + arch;
  }
  function projectCard(p, t) {
    projCur = p.currency;
    const meta = [t.n === 1 ? '1 dépense' : `${t.n} dépenses`];
    if (p.archived) meta.unshift('🗄 archivé');
    if (t.hasBudget) meta.push(`budget ${m(t.budget)}`);
    if (t.overBudget) meta.push(`⚠︎ dépasse de ${m(t.overBudget)}`);
    else if (t.cost > 0 && t.remaining === 0) meta.push('✓ tout est payé');
    return `<article class="item prov project ${t.overBudget ? 'over' : ''} ${p.archived ? 'archived' : ''}" data-action="project-open" data-id="${esc(p.id)}" tabindex="0" role="button" aria-label="Voir le projet ${esc(p.name)}">
        <div class="main">
          <div class="title">${esc(p.name)}</div>
          <div class="meta">${esc(meta.join(' · '))}</div>
          <div class="proj-stats">
            <div><span class="k">Coût prévu</span><strong>${m(t.cost)}</strong></div>
            <div><span class="k">Avancé</span><strong>${m(t.advance)}</strong></div>
            <div><span class="k">Reste à payer</span><strong class="${t.remaining > 0 ? 'out' : ''}">${m(t.remaining)}</strong></div>
          </div>
          ${t.cost > 0 ? `<div class="bar" role="img" aria-label="${t.paidPct} % déjà payé"><span style="width:${t.paidPct}%"></span></div>` : ''}
          ${tresoRow(t)}
        </div>
        <span class="chev" aria-hidden="true">›</span>
      </article>`;
  }

  // Cash du projet sur la carte : enchaîne avec « Reste à payer » de la ligne du dessus
  function tresoRow(t) {
    if (!t.hasCash) return '';
    return `<div class="proj-stats proj-treso">
            <div><span class="k">Cash disponible</span><strong class="${t.cash < 0 ? 'neg' : ''}">${m(t.cash)}</strong></div>
            <div><span class="k">${t.surplus ? 'Cash en trop' : 'Reste à prévoir'}</span><strong class="${t.surplus || !t.toPlan ? 'pos' : 'out'}">${m(t.surplus || t.toPlan)}</strong></div>
            <div><span class="k">Couvert par le cash</span><strong>${coverPct(t)} %</strong></div>
          </div>`;
  }
  function coverPct(t) { return t.remaining > 0 ? Math.min(100, Math.max(0, Math.round(t.cash / t.remaining * 100))) : 100; }
  // Historique du cash : apports, retraits et paiements pris sur le cash, du plus récent au plus ancien
  function cashHistory(p) {
    const rows = p.cashMoves.map(x => ({ date: x.date, amount: x.amount, label: x.note || (x.amount > 0 ? 'Apport' : 'Retrait') }));
    for (const i of p.items) for (const x of i.payments) if (x.cash) rows.push({ date: x.date, amount: -x.amount, label: `Paiement ${i.label}${x.note ? ` (${x.note})` : ''}` });
    return rows.sort((a, b) => b.date.localeCompare(a.date));
  }
  // Cash du projet : apports et retraits. Un retrait lié à une dépense est un paiement de cette dépense pris sur le cash
  // (même donnée que la case « 💰 cash » d'un paiement) : il compte dans l'avance de la dépense et une seule fois dans le cash.
  function openProjectCash(id) {
    const p = state.projects.find(x => x.id === id); if (!p) return;
    const dlg = $('#dlg-pcash'); const f = $('#form-pcash'); f.reset();
    projCur = p.currency;
    $('#pcash-title').textContent = `Cash du projet : ${p.name}`;
    f.querySelectorAll('[data-cur]').forEach(el => { el.textContent = curSymbol(p.currency); });
    const box = $('#pcash-moves');
    const itemOpts = `<option value="">Aucune dépense (retrait libre)</option>` + p.items.map(i => {
      const c = itemCalc(i);
      return `<option value="${esc(i.id)}">${esc(i.label)}${c.remaining ? ` · reste ${esc(m(c.remaining))}` : ''}</option>`;
    }).join('');
    const addRow = (x = {}) => {
      const row = document.createElement('div'); row.className = 'pay-row cash-row';
      row.innerHTML = `<input name="cm_date" type="date" required aria-label="Date">
        <select name="cm_sign" aria-label="Type"><option value="1">+ Apport</option><option value="-1">− Retrait</option></select>
        <input name="cm_amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Montant" aria-label="Montant">
        <input name="cm_note" type="text" maxlength="60" placeholder="Note (facultatif)" aria-label="Note">
        <button type="button" class="icon-btn" data-pay-del aria-label="Retirer cette ligne">✕</button>
        <select name="cm_item" class="cm-item" aria-label="Dépense payée avec ce retrait">${itemOpts}</select>`;
      const [d, sign, amt, note] = row.children; const item = row.querySelector('[name=cm_item]');
      d.value = x.date || today(); sign.value = (x.amount ?? 1) < 0 ? '-1' : '1';
      amt.value = x.amount && !x.blank ? Math.abs(x.amount) : ''; note.value = x.note || '';
      item.value = x.itemId || ''; row.dataset.pid = x.pid || x.id || '';
      const sync = () => { item.hidden = sign.value !== '-1' || !p.items.length; };
      sign.addEventListener('change', sync); sync();
      box.appendChild(row); return row;
    };
    const readRows = () => [...box.querySelectorAll('.cash-row')].map(r => {
      const sign = Number(r.children[1].value), item = r.querySelector('[name=cm_item]').value;
      return { pid: r.dataset.pid, date: r.children[0].value, amount: Math.abs(num(r.children[2].value)) * sign, note: r.children[3].value, itemId: sign < 0 && p.items.some(i => i.id === item) ? item : '' };
    }).filter(x => x.amount !== 0);
    const calc = () => {
      projCur = p.currency;
      const rows = readRows();
      const free = num(rows.filter(x => !x.itemId).reduce((s, x) => s + x.amount, 0));
      const paid = num(-rows.filter(x => x.itemId).reduce((s, x) => s + x.amount, 0));
      $('#pcash-calc').innerHTML = `<span class="k">Cash disponible</span><strong class="${free - paid < 0 ? 'neg' : ''}">${m(num(free - paid))}</strong>
        <span class="hint">Apports − retraits ${m(free)}${paid ? ` − dépenses payées avec le cash ${m(paid)}` : ''}</span>`;
    };
    box.innerHTML = '';
    // Lignes : apports/retraits libres + paiements de dépenses pris sur le cash, par date
    const rows = [...p.cashMoves.map(x => ({ ...x })),
      ...p.items.flatMap(i => i.payments.filter(x => x.cash).map(x => ({ pid: x.id, date: x.date, amount: -x.amount, note: x.note, itemId: i.id })))];
    rows.sort((a, b) => a.date.localeCompare(b.date)).forEach(x => addRow(x));
    if (!box.children.length) addRow();
    $('#pcash-add-in').onclick = () => { addRow({ amount: 1, blank: true }).children[2].focus(); calc(); };
    $('#pcash-add-out').onclick = () => { const r = addRow({ amount: -1, blank: true }); (p.items.length ? r.querySelector('[name=cm_item]') : r.children[2]).focus(); calc(); };
    box.onclick = e => { const b = e.target.closest('[data-pay-del]'); if (!b) return; b.closest('.cash-row').remove(); calc(); };
    // Choisir une dépense propose son reste à payer comme montant
    box.onchange = e => {
      if (e.target.name !== 'cm_item') return;
      const r = e.target.closest('.cash-row'); const i = p.items.find(x => x.id === e.target.value);
      if (i && !r.children[2].value) { const rem = itemCalc(i).remaining; if (rem) r.children[2].value = rem; }
      calc();
    };
    f.oninput = calc; calc();
    $('#pcash-paid').innerHTML = '';
    openDialog(dlg, () => {
      const rows = readRows();
      p.cashMoves = normCashMoves(rows.filter(x => !x.itemId).map(x => ({ ...x, id: x.pid })));
      for (const i of p.items) {
        const mine = rows.filter(x => x.itemId === i.id).map(x => ({ id: x.pid || uid(), date: x.date, amount: -x.amount, note: x.note, cash: true }));
        i.payments = normPayments([...i.payments.filter(x => !x.cash), ...mine]);
        withPayments(i);
      }
      save(); toast('Cash du projet enregistré');
    }, { editing: false });
  }

  async function toggleArchive(id) {
    const p = state.projects.find(x => x.id === id); if (!p) return;
    if (!p.archived) {
      const t = projectTotals(p); projCur = p.currency;
      const text = t.remaining > 0 ? `Il reste ${m(t.remaining)} à payer sur ce projet. ` : '';
      if (!await confirmBox(`Archiver « ${p.name} » ?`, text + 'Il sera rangé dans « Projets archivés » et ne comptera plus dans les totaux. Tu pourras le réactiver.', 'Archiver')) return;
    }
    p.archived = !p.archived;
    $('#dlg-project').close();
    save(); toast(p.archived ? 'Projet archivé' : 'Projet réactivé');
  }

  let openProjectId = null;
  function openProject(id) {
    openProjectId = id; renderProjectDetail();
    const dlg = $('#dlg-project');
    if (!dlg.open) {
      openLayer(dlg); dlg.scrollTop = 0;
      try { history.pushState({ fiche: true }, ''); } catch (e) { /* ignore */ }
    }
  }
  function renderProjectDetail() {
    const p = state.projects.find(x => x.id === openProjectId); if (!p) { $('#dlg-project').close(); return; }
    const t = projectTotals(p); projCur = p.currency;
    $('#project-detail').innerHTML = `
      <div class="acc-head"><div class="main"><h3>${esc(p.name)}</h3><div class="role">${esc([p.archived ? 'Archivé' : '', p.currency !== 'EUR' ? `Montants en ${curName(p.currency)}` : '', p.note].filter(Boolean).join(' · '))}</div></div>
        <button class="icon-btn" data-action="project-edit" data-id="${esc(p.id)}" aria-label="Modifier le projet">✎</button></div>
      <div class="detail-stats proj-detail-stats">
        <div class="stat"><div class="k">Budget</div><div class="v">${t.hasBudget ? m(t.budget) : '—'}</div></div>
        <div class="stat"><div class="k">Coût estimé</div><div class="v">${m(t.estimated)}</div></div>
        <div class="stat"><div class="k">Coût final</div><div class="v">${m(t.final)}</div></div>
        <div class="stat"><div class="k">Avancé</div><div class="v">${m(t.advance)}</div></div>
        <div class="stat"><div class="k">Reste à payer</div><div class="v ${t.remaining > 0 ? 'out' : ''}">${m(t.remaining)}</div></div>
        <div class="stat"><div class="k">${t.overBudget ? 'Dépassement' : 'Marge sur budget'}</div><div class="v ${t.overBudget ? 'neg' : 'pos'}">${t.hasBudget ? m(Math.abs(t.budget - t.budgetedCost)) : '—'}</div></div>
        <button type="button" class="stat stat-btn" data-action="project-cash" data-id="${esc(p.id)}" aria-label="Gérer le cash du projet"><div class="k">Cash disponible ✎</div><div class="v ${t.cash < 0 ? 'neg' : ''}">${t.hasCash ? m(t.cash) : '+ Ajouter'}</div></button>
        <div class="stat"><div class="k">${t.surplus ? 'Cash en trop' : 'Reste à prévoir'}</div><div class="v ${t.surplus || !t.toPlan ? 'pos' : 'out'}">${m(t.surplus || t.toPlan)}</div></div>
        <div class="stat"><div class="k">Couvert par le cash</div><div class="v">${t.hasCash ? coverPct(t) + ' %' : '—'}</div></div>
      </div>
      ${t.cost > 0 ? `<div class="prov"><div class="bar" role="img" aria-label="${t.paidPct} % déjà payé"><span style="width:${t.paidPct}%"></span></div></div>
      <p class="hint proj-paid">${t.paidPct} % du coût prévu (${m(t.cost)}) déjà payé</p>` : ''}
      <div class="section-head proj-head"><h4>Dépenses</h4><button class="btn small" data-action="pexp-new" data-id="${esc(p.id)}">+ Dépense</button></div>
      <div class="list">${p.items.length ? p.items.map(i => pexpItem(p, i)).join('') : '<div class="empty">Aucune dépense. Ajoutez-en une avec « + Dépense ».</div>'}</div>
      <p class="hint proj-note">Coût prévu = coût final, sinon coût estimé, sinon budget. Reste à payer = coût prévu − paiements. Cash disponible = apports − retraits − paiements cochés « cash ». Reste à prévoir = reste à payer − cash disponible.</p>
      <div class="section-head proj-head"><h4>Contacts fournisseurs</h4><button class="btn small" data-action="pcontact-new" data-id="${esc(p.id)}">+ Contact</button></div>
      <div class="list">${p.contacts.length ? p.contacts.map(c => contactItem(p, c)).join('') : '<div class="empty">Aucun contact. Ajoutez vos artisans, traiteur, salle… avec « + Contact ».</div>'}</div>
      <button class="btn ${p.archived ? '' : 'ghost'} full" data-action="project-archive" data-id="${esc(p.id)}">${p.archived ? '↺ Réactiver le projet' : '🗄 Archiver le projet (terminé)'}</button>`;
  }
  function pexpItem(p, i) {
    const c = itemCalc(i); projCur = p.currency;
    const flags = [];
    if (c.overBudget) flags.push(`<span class="neg">⚠︎ dépasse le budget de ${m(c.overBudget)}</span>`);
    if (c.overpaid) flags.push(`<span class="warn">avance supérieure au coût de ${m(c.overpaid)}</span>`);
    if (c.cost !== null && c.remaining === 0 && !c.overpaid) flags.push('<span class="pos">✓ payé</span>');
    if (c.cost === null) flags.push('coût à renseigner');
    else if (c.basis === 'budget') flags.push('sur la base du budget');
    return `<div class="item pexp ${c.overBudget ? 'over' : ''}">
      <div class="main">
        <div class="title">${esc(i.label)}</div>
        <div class="pexp-grid">
          <div><span class="k">Budget</span><strong>${optM(i.budget)}</strong></div>
          <div><span class="k">Coût estimé</span><strong>${optM(i.estimated)}</strong></div>
          <div><span class="k">Avance</span><strong>${m(i.advance)}</strong></div>
          <div><span class="k">Reste à payer</span><strong class="${c.remaining > 0 ? 'out' : ''}">${optM(c.remaining)}</strong></div>
          <div><span class="k">Coût final</span><strong>${optM(i.final)}</strong></div>
        </div>
        ${flags.length ? `<div class="meta">${flags.join(' · ')}</div>` : ''}
        ${i.payments.length ? `<details class="pays"><summary>${i.payments.length} paiement${i.payments.length > 1 ? 's' : ''}</summary>
          <ul>${i.payments.map(x => `<li><span>${fmtDate(x.date)}</span><strong>${m(x.amount)}</strong>${x.note || x.cash ? `<em>${x.cash ? '💰 cash' : ''}${x.note && x.cash ? ' · ' : ''}${esc(x.note)}</em>` : ''}</li>`).join('')}</ul></details>` : ''}
      </div>
      <button class="icon-btn" data-action="pexp-edit" data-id="${esc(p.id)}" data-item="${esc(i.id)}" aria-label="Modifier">✎</button>
    </div>`;
  }

  // Numéro pour les liens tel: / WhatsApp : chiffres et + seulement ; 00 devient +
  function telHref(phone) { return phone.replace(/[^\d+]/g, '').replace(/^00/, '+'); }
  // wa.me veut le numéro international sans le + (le bouton n'est proposé qu'avec un indicatif)
  function waNumber(phone) { return telHref(phone).replace(/^\+/, ''); }
  function contactItem(p, c) {
    const tel = c.phone ? telHref(c.phone) : '';
    const intl = tel.startsWith('+');
    const sub = [c.role, c.phone, c.email].filter(Boolean);
    return `<div class="item contact">
      <div class="main">
        <div class="title">${esc(c.name || c.role || c.phone || c.email)}</div>
        ${sub.length ? `<div class="meta">${sub.map(esc).join(' · ')}</div>` : ''}
        ${c.note ? `<div class="meta contact-note">${esc(c.note)}</div>` : ''}
        <div class="contact-btns">
          ${tel ? `<a class="btn small" href="tel:${esc(tel)}">📞 Appeler</a>` : ''}
          ${tel && intl ? `<a class="btn small" href="https://wa.me/${esc(waNumber(c.phone))}" target="_blank" rel="noopener">💬 WhatsApp</a>` : ''}
          ${tel && !intl ? `<a class="btn small" href="sms:${esc(tel)}">💬 SMS</a>` : ''}
          ${c.email ? `<a class="btn small" href="mailto:${esc(c.email)}?subject=${encodeURIComponent(p.name)}">✉️ Email</a>` : ''}
        </div>
      </div>
      <button class="icon-btn" data-action="pcontact-edit" data-id="${esc(p.id)}" data-item="${esc(c.id)}" aria-label="Modifier le contact">✎</button>
    </div>`;
  }
  function openProjectContact(projectId, contactId) {
    const p = state.projects.find(x => x.id === projectId); if (!p) return;
    const c = contactId ? p.contacts.find(x => x.id === contactId) : null;
    const dlg = $('#dlg-pcontact'); const f = $('#form-pcontact'); f.reset();
    $('#pcontact-title').textContent = c ? 'Modifier le contact' : `Nouveau contact : ${p.name}`;
    for (const k of ['name', 'role', 'phone', 'email', 'note']) f[k].value = c?.[k] || '';
    setOnly(dlg, c ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { p.contacts = p.contacts.filter(x => x.id !== contactId); save(); toast('Contact supprimé'); return; }
      const v = {}; for (const k of ['name', 'role', 'phone', 'email', 'note']) v[k] = (d[k] || '').trim();
      if (!v.name) return;
      if (c) Object.assign(c, v); else p.contacts.push({ id: uid(), ...v });
      save(); toast(c ? 'Contact modifié' : 'Contact ajouté');
    }, { editing: !!c, what: () => `le contact « ${c.name} »` });
  }

  function openProjectForm(id) {
    const dlg = $('#dlg-proj'); const f = $('#form-proj'); f.reset();
    const p = id ? state.projects.find(x => x.id === id) : null;
    f.name.value = p?.name || ''; f.note.value = p?.note || '';
    f.currency.innerHTML = CURRENCIES.map(([c, l]) => `<option value="${c}">${esc(l)}</option>`).join('');
    f.currency.value = p?.currency || lastCurrency();
    setOnly(dlg, p ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') {
        state.projects = state.projects.filter(x => x.id !== id);
        if (openProjectId === id) $('#dlg-project').close();
        save(); toast('Projet supprimé'); return;
      }
      const v = { name: d.name.trim(), note: (d.note || '').trim(), currency: validCur(d.currency) };
      if (!v.name) return;
      if (p) { Object.assign(p, v); save(); }
      else { const np = { id: uid(), ...v, items: [], contacts: [] }; state.projects.push(np); save(); openProject(np.id); }
    }, { editing: !!p, what: () => `le projet « ${p.name} »`, deleteText: () => [p.items.length ? `${p.items.length} dépense(s)` : '', p.contacts.length ? `${p.contacts.length} contact(s)` : ''].filter(Boolean).join(' et ').replace(/^(.+)$/, 'Ses $1 seront aussi supprimés.') });
  }

  function openProjectExpense(projectId, itemId) {
    const p = state.projects.find(x => x.id === projectId); if (!p) return;
    const i = itemId ? p.items.find(x => x.id === itemId) : null;
    const dlg = $('#dlg-pexp'); const f = $('#form-pexp'); f.reset();
    $('#pexp-title').textContent = i ? 'Modifier la dépense' : `Nouvelle dépense : ${p.name}`;
    f.label.value = i?.label || '';
    for (const k of ['budget', 'estimated', 'final']) f[k].value = i?.[k] ?? '';
    const box = $('#pexp-pays');
    const addRow = (x = {}) => {
      const row = document.createElement('div'); row.className = 'pay-row';
      row.innerHTML = `<input name="pay_date" type="date" required aria-label="Date du paiement">
        <input name="pay_amount" type="number" inputmode="decimal" step="0.01" min="0" placeholder="Montant" aria-label="Montant du paiement">
        <input name="pay_note" type="text" maxlength="60" placeholder="Note, mode (facultatif)" aria-label="Note du paiement">
        <label class="pay-cash" title="Payé avec le cash du projet"><input type="checkbox" name="pay_cash"> 💰 cash</label>
        <button type="button" class="icon-btn" data-pay-del aria-label="Retirer ce paiement">✕</button>`;
      row.children[0].value = x.date || today(); row.children[1].value = x.amount ?? ''; row.children[2].value = x.note || '';
      row.querySelector('[name=pay_cash]').checked = x.cash ?? cashDefault;
      box.appendChild(row); return row;
    };
    // Nouveau paiement : pris sur le cash par défaut quand le projet a du cash disponible
    const cashDefault = projectTotals(p).cash > 0;
    const readPays = () => normPayments([...box.querySelectorAll('.pay-row')].map(r => ({ date: r.children[0].value, amount: r.children[1].value, note: r.children[2].value, cash: r.querySelector('[name=pay_cash]').checked })));
    box.innerHTML = '';
    (i ? i.payments : []).forEach(x => addRow(x));
    if (!box.children.length) addRow();
    $('#pexp-pay-add').onclick = () => { addRow().children[1].focus(); calc(); };
    box.onclick = e => { const b = e.target.closest('[data-pay-del]'); if (!b) return; b.closest('.pay-row').remove(); if (!box.children.length) addRow(); calc(); };
    const calc = () => {
      const pays = readPays();
      $('#pexp-pay-total').textContent = pays.length > 1 ? `Total payé : ${m(num(pays.reduce((s, x) => s + x.amount, 0)))}` : '';
      const c = itemCalc(withPayments({ budget: optNum(f.budget.value), estimated: optNum(f.estimated.value), final: optNum(f.final.value), payments: pays }));
      const el = $('#pexp-calc');
      if (c.cost === null) { el.innerHTML = '<span class="k">Reste à payer</span><strong>—</strong><span class="hint">Renseignez le budget, le coût estimé ou le coût final.</span>'; return; }
      el.innerHTML = `<span class="k">Reste à payer</span><strong class="${c.remaining > 0 ? 'out' : ''}">${m(c.remaining)}</strong>
        <span class="hint">Coût ${c.basis} ${m(c.cost)} − paiements${c.overpaid ? ` · avance supérieure au coût de ${m(c.overpaid)}` : ''}${c.overBudget ? ` · <span class="neg">dépasse le budget de ${m(c.overBudget)}</span>` : ''}</span>`;
    };
    projCur = p.currency; const sym = curSymbol(p.currency);
    f.querySelectorAll('[data-cur]').forEach(el => { el.textContent = sym; });
    f.oninput = () => { projCur = p.currency; calc(); }; calc();
    setOnly(dlg, i ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { p.items = p.items.filter(x => x.id !== itemId); save(); return; }
      const v = withPayments({ label: d.label.trim(), budget: optNum(d.budget), estimated: optNum(d.estimated), final: optNum(d.final), payments: readPays() });
      if (!v.label) return;
      if (i) Object.assign(i, v); else p.items.push({ id: uid(), ...v });
      save(); toast(i ? 'Dépense modifiée' : 'Dépense ajoutée');
    }, { editing: !!i, what: () => `la dépense « ${i.label} »` });
  }

  // ---------- analyses ----------
  function totalAt(dateMax) { return state.accounts.reduce((s, a) => s + balanceAt(a.id, dateMax), 0); }
  function endOfMonth(key) { const [y, m] = key.split('-').map(Number); return `${key}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`; }
  // Effet net (tous comptes) des mouvements programmés pas encore passés d'un mois
  function scheduledNet(key) {
    let s = 0;
    for (const c of state.charges) {
      if (!isDueMonth(c, key) || key in c.paid) continue;
      if (c.kind === 'in') s += c.amount; else if (c.kind === 'out') s -= c.amount;
    }
    return s;
  }
  function renderAnalyses() {
    const sel = $('#ana-month'); const cur = sel.dataset.init ? sel.value : monthKey(); sel.dataset.init = '1';
    const months = [...new Set([monthKey(), ...state.movements.map(m => monthKey(m.date))])].sort().reverse();
    sel.innerHTML = months.map(k => `<option value="${k}">${esc(cap(monthLabel(k)))}</option>`).join('');
    sel.value = months.includes(cur) ? cur : monthKey();
    const key = sel.value;

    // 1) Dépenses par catégorie (barres horizontales, une seule série)
    const by = new Map();
    for (const m of state.movements) {
      if (m.type !== 'out' || monthKey(m.date) !== key) continue;
      const c = m.category || 'Sans catégorie';
      by.set(c, (by.get(c) || 0) + m.amount);
    }
    let cats = [...by.entries()].sort((a, b) => b[1] - a[1]);
    if (cats.length > 8) { const rest = cats.slice(7).reduce((s, x) => s + x[1], 0); cats = [...cats.slice(0, 7), ['Autres', rest]]; }
    const totalOut = cats.reduce((s, x) => s + x[1], 0);
    const max = cats.length ? cats[0][1] : 0;
    const catHtml = cats.length ? `<div class="hbars">${cats.map(([c, v]) => {
      const budget = state.budgets.find(b => norm(b.category) === norm(c));
      return `<div class="hbar" title="${esc(c)} : ${money(v)} (${Math.round(v / totalOut * 100)} %)${budget ? ' · budget ' + money(budget.limit) : ''}">
        <span class="lbl">${esc(c)}</span>
        <span class="track"><span class="fill" style="width:${Math.max(2, v / max * 100)}%"></span></span>
        <span class="val out">${spent(v)}</span></div>`;
    }).join('')}</div><p class="hint">Total des dépenses : <strong class="out">${spent(totalOut)}</strong> (virements entre comptes exclus)</p>`
      : '<div class="empty">Aucune dépense ce mois-ci.</div>';

    // 2) Évolution du solde total sur 12 mois (fin de mois)
    const nowI = monthIndex(monthKey());
    const pts = [];
    for (let i = nowI - 11; i <= nowI; i++) { const k = keyFromIndex(i); pts.push({ k, v: i === nowI ? totalAt('9999-12-31') : totalAt(endOfMonth(k)) }); }
    const firstMove = state.movements.reduce((m, x) => (m && m < x.date ? m : x.date), '');
    const shown = firstMove ? pts.filter(p => p.k >= monthKey(firstMove) || p.k === monthKey()) : pts.slice(-1);
    const lineHtml = shown.length >= 2 ? lineChart(shown) : '<div class="empty">La courbe apparaîtra après un mois d\'utilisation.</div>';

    // 3) Projection fin de mois / mois prochain avec les mouvements programmés
    const now = totalAt('9999-12-31');
    const endThis = now + scheduledNet(monthKey());
    const nextK = keyFromIndex(nowI + 1);
    const endNext = endThis + scheduledNet(nextK);
    const prov = state.accounts.reduce((s, a) => s + provisioned(a.id), 0);

    $('#analyses').innerHTML = `
      <div class="card ana"><div class="title">Dépenses par catégorie</div>${catHtml}</div>
      <div class="card ana"><div class="title">Évolution du solde total</div>${lineHtml}</div>
      <div class="card ana"><div class="title">Projection</div>
        <div class="dash-month">
          <div class="stat"><div class="k">Aujourd'hui</div><div class="v">${money(now)}</div></div>
          <div class="stat"><div class="k">Fin ${esc(monthLabel(monthKey()))}</div><div class="v ${endThis < 0 ? 'neg' : ''}">${money(endThis)}</div></div>
          <div class="stat"><div class="k">Fin ${esc(monthLabel(nextK))}</div><div class="v ${endNext < 0 ? 'neg' : ''}">${money(endNext)}</div></div>
        </div>
        <p class="hint">Soldes cumulés + mouvements programmés à venir (entrées et retraits)${prov ? `, dont ${money(prov)} déjà mis en provision` : ''}. Les dépenses ponctuelles ne sont pas anticipées.</p>
      </div>`;
  }
  function lineChart(pts) {
    const W = 340, H = 150, padL = 8, padR = 8, padT = 14, padB = 22;
    const vals = pts.map(p => p.v); let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi === lo) { hi += 1; lo -= 1; }
    const span = hi - lo; lo -= span * 0.1; hi += span * 0.1;
    const x = i => padL + (W - padL - padR) * (pts.length === 1 ? 0.5 : i / (pts.length - 1));
    const y = v => padT + (H - padT - padB) * (1 - (v - lo) / (hi - lo));
    const d = pts.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    const area = `${d}L${x(pts.length - 1).toFixed(1)},${H - padB}L${x(0).toFixed(1)},${H - padB}Z`;
    const short = k => new Date(+k.slice(0, 4), +k.slice(5) - 1, 1).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
    const step = Math.ceil(pts.length / 6);
    const labels = pts.map((p, i) => (i % step === 0 || i === pts.length - 1) ? `<text x="${x(i).toFixed(1)}" y="${H - 6}" text-anchor="middle">${esc(short(p.k))}</text>` : '').join('');
    const last = pts[pts.length - 1];
    const hits = pts.map((p, i) => `<g class="pt" data-tip="${esc(cap(monthLabel(p.k)))} : ${esc(money(p.v))}"><rect x="${(x(i) - (W / pts.length) / 2).toFixed(1)}" y="0" width="${(W / pts.length).toFixed(1)}" height="${H - padB}" fill="transparent"></rect>
      <line x1="${x(i).toFixed(1)}" x2="${x(i).toFixed(1)}" y1="${padT}" y2="${H - padB}"></line><circle cx="${x(i).toFixed(1)}" cy="${y(p.v).toFixed(1)}" r="4"></circle>
      <title>${esc(cap(monthLabel(p.k)))} : ${money(p.v)}</title></g>`).join('');
    return `<svg class="line" viewBox="0 0 ${W} ${H}" role="img" aria-label="Solde total fin de mois sur ${pts.length} mois, dernier ${money(last.v)}">
      <line class="base" x1="${padL}" x2="${W - padR}" y1="${H - padB}" y2="${H - padB}"></line>
      <path class="area" d="${area}"></path><path class="stroke" d="${d}"></path>
      <circle class="end" cx="${x(pts.length - 1).toFixed(1)}" cy="${y(last.v).toFixed(1)}" r="4"></circle>
      ${labels}${hits}</svg>
      <div class="line-cap">Maintenant : <strong>${money(last.v)}</strong> · touchez un point pour le détail</div>`;
  }

  // ---------- rappel de sauvegarde ----------
  function dismissedBackup() { try { return sessionStorage.getItem('mesdepenses.backupDismissed') === '1'; } catch (e) { return false; } }
  function daysSince(iso) { return iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 864e5) : Infinity; }
  function renderBackupBanner() {
    const d = daysSince(state.meta.lastBackup);
    const show = state.movements.length >= 10 && d >= 30 && !dismissedBackup();
    const el = $('#backup-banner'); el.hidden = !show;
    if (show) el.innerHTML = `💾 ${d === Infinity ? 'Aucune sauvegarde de vos données' : `Dernière sauvegarde il y a ${d} jours`}. <button class="btn small" data-action="export">Sauvegarder</button> <button class="icon-btn" data-action="backup-dismiss" aria-label="Plus tard">✕</button>`;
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
    }, { editing: !!al, what: () => 'cette alerte' });
  }

  function renderDashboard() {
    const key = monthKey(), tot = dayView();
    const dayLabel = fmtDate(today()).slice(0, 5);
    const plus = v => v ? '+' + money(v) : money(0), minus = v => v ? spent(v) : money(0);
    let tb = 0, tp = 0, tc = 0;
    const rows = state.accounts.map(a => {
      const b = balance(a.id), p = provisioned(a.id), c = upcoming(a.id, key), r = b - p - c, d = dayView(a.id);
      tb += b; tp += p; tc += c;
      const sub = []; if (p) sub.push(`provisions −${money(p)}`);
      if (c > 0) sub.push(`à venir ce mois −${money(c)}`); else if (c < 0) sub.push(`virements à recevoir +${money(-c)}`);
      return `<div class="item dash-acc" data-action="account-open" data-acc="${esc(a.id)}" tabindex="0" role="button" aria-label="Voir le détail du compte ${esc(a.name)}">
        <div class="dash-acc-head">${badge(a)}
          <div class="main"><div class="title">${esc(a.name)}</div><div class="meta">${sub.length ? esc('Disponible · ' + sub.join(' · ')) : 'Disponible'}</div></div>
          <div class="amt ${r < 0 ? 'neg' : 'pos'}">${money(r)}</div></div>
        <div class="day-grid">
          <div><span>Solde aujourd'hui</span><strong class="${d.now < 0 ? 'neg' : ''}">${money(d.now)}</strong></div>
          <div><span>Encaissé à date</span><strong class="${d.inc ? 'pos' : ''}">${plus(d.inc)}</strong></div>
          <div><span>Dépensé à date</span><strong class="${d.out ? 'out' : ''}">${minus(d.out)}</strong></div>
          <div><span>Fin de mois prévue</span><strong class="${d.eom < 0 ? 'neg' : ''}">${money(d.eom)}</strong></div>
        </div></div>`;
    }).join('');
    const total = tb - tp - tc, rest = tot.pin - tot.pout;
    $('#dashboard').innerHTML = `
      <div class="dash-total">
        <div class="k">Reste réellement disponible (tous comptes)</div>
        <div class="v">${money(total)}</div>
        <div class="s"><span>Soldes aujourd'hui ${money(tb)}</span><span>Provisions −${money(tp)}</span><span>À venir ce mois ${tc >= 0 ? '−' + money(tc) : '+' + money(-tc)}</span></div>
        <div class="day-grid">
          <div><span>Solde aujourd'hui (${esc(dayLabel)})</span><strong>${money(tot.now)}</strong></div>
          <div><span>Encaissé à date</span><strong>${plus(tot.inc)}</strong></div>
          <div><span>Dépensé à date</span><strong>${minus(tot.out)}</strong></div>
          <div><span>Fin de mois prévue</span><strong>${money(tot.eom)}</strong></div>
        </div>
        <div class="s"><span>Solde au 1er ${esc(monthLabel(key).split(' ')[0])} ${money(tot.start)}</span><span>Reste prévu ${rest >= 0 ? plus(rest) : spent(-rest)}</span></div>
      </div>
      <div class="list">${rows}</div>
      <p class="hint">Encaissé et dépensé : opérations du 1er à aujourd'hui (virements entre comptes comptés par compte, pas dans le total). Fin de mois prévue : solde d'aujourd'hui + opérations programmées pas encore passées et saisies datées d'ici la fin du mois.</p>`;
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

  // ---------- fenêtres (sous l'en-tête) ----------
  // Les fenêtres s'ouvrent sous l'en-tête, qui reste visible et cliquable.
  // Dans l'appli Android, les fenêtres passent au-dessus de l'en-tête (feuilles et pages plein écran)
  let layerZ = document.documentElement.classList.contains('native') ? 1100 : 40;
  function syncHeaderHeight() {
    const h = $('.top').getBoundingClientRect().bottom;
    document.documentElement.style.setProperty('--hh', `${Math.max(0, Math.round(h))}px`);
    // Marge du bas : la barre de navigation Android (boutons ou geste) se dessine
    // par-dessus l'appli. On prend l'encoche système si le WebView la fournit,
    // sinon une hauteur de barre standard quand l'appli occupe tout l'écran.
    let sab = 0;
    try {
      const probe = document.createElement('div');
      probe.style.cssText = 'position:fixed;bottom:0;height:0;padding-bottom:env(safe-area-inset-bottom);visibility:hidden';
      document.body.appendChild(probe); sab = parseFloat(getComputedStyle(probe).paddingBottom) || 0; probe.remove();
    } catch (e) { /* ignore */ }
    if (!sab && isNative && /Android/i.test(navigator.userAgent) && window.innerHeight >= screen.height - 2) sab = 48;
    // Valeur exacte fournie par l'appli Android (barre de navigation, clavier ouvert ou non)
    if (window.__mdInsets) sab = window.__mdInsets.bottom;
    document.documentElement.style.setProperty('--sab', `${Math.round(sab)}px`);
  }
  function openLayers() { return [...document.querySelectorAll('dialog')].filter(d => d.open); }
  function syncVeil() {
    const any = openLayers().length > 0;
    $('#veil').hidden = !any; document.body.classList.toggle('layer-open', any);
    // Le voile reste juste sous la fenêtre du dessus, même après la fermeture d'une fenêtre empilée
    const top = topLayer(); if (top) $('#veil').style.zIndex = String((+top.style.zIndex || layerZ) - 1);
  }
  function openLayer(dlg) {
    syncHeaderHeight();
    if (!dlg.open) dlg.show();
    dlg.style.zIndex = String(++layerZ);
    $('#veil').style.zIndex = String(layerZ - 1);
    syncVeil();
    const first = dlg.querySelector('input:not([type=hidden]):not([disabled]), select, textarea');
    if (first && !('ontouchstart' in window)) first.focus({ preventScroll: true });
  }
  function topLayer() { return openLayers().sort((a, b) => (+b.style.zIndex || 0) - (+a.style.zIndex || 0))[0]; }
  function formSnapshot(form) { return form ? JSON.stringify([...new FormData(form)]) : ''; }
  function isDirty(dlg) {
    if (dlg.id === 'dlg-confirm' || dlg.id === 'dlg-ask') return false;
    const form = dlg.querySelector('form');
    return !!(form && dlg._snapshot !== undefined && formSnapshot(form) !== dlg._snapshot);
  }
  // Popup de confirmation (remplace les confirmations du navigateur)
  function confirmBox(title, text, okLabel = 'Confirmer', danger = false) {
    return new Promise(resolve => {
      const d = $('#dlg-ask');
      $('#ask-title').textContent = title; $('#ask-text').textContent = text || ''; $('#ask-text').hidden = !text;
      const ok = $('#ask-ok'); ok.textContent = okLabel; ok.className = 'btn ' + (danger ? 'danger-fill' : 'primary');
      const done = () => { d.removeEventListener('close', done); resolve(d.returnValue === 'ok'); };
      d.returnValue = ''; d.addEventListener('close', done); openLayer(d);
    });
  }
  function askSave() {
    return new Promise(resolve => {
      const d = $('#dlg-confirm');
      const done = () => { d.removeEventListener('close', done); resolve(d.returnValue || 'cancel'); };
      d.returnValue = ''; d.addEventListener('close', done); openLayer(d);
    });
  }
  // Logo : retour à l'accueil depuis n'importe où, en proposant d'enregistrer
  async function goHome() {
    const dirty = openLayers().filter(isDirty);
    if (dirty.length) {
      const choice = await askSave();
      if (choice === 'cancel') return false;
      if (choice === 'save') {
        for (const d of dirty.sort((a, b) => (+b.style.zIndex) - (+a.style.zIndex))) {
          const form = d.querySelector('form'); const ok = form.querySelector('button[value=ok]');
          if (!form.checkValidity()) { form.reportValidity(); return false; }
          d._skipConfirm = true; form.requestSubmit(ok);
        }
      }
    }
    for (const d of openLayers()) if (d.open) d.close('cancel');
    syncVeil();
    window.scrollTo({ top: 0, behavior: 'smooth' });
    return true;
  }

  // ---------- dialogues ----------
  // opts.editing : élément existant → enregistrer une modification ou supprimer
  // demande d'abord une confirmation.
  function openDialog(dlg, onClose, opts = {}) {
    const form = dlg.querySelector('form');
    const handler = () => {
      dlg.removeEventListener('close', handler);
      form.removeEventListener('submit', guard);
      if (dlg.returnValue && dlg.returnValue !== 'cancel') onClose(dlg.returnValue, Object.fromEntries(new FormData(form)));
    };
    const guard = async e => {
      const v = e.submitter ? e.submitter.value : 'ok';
      if (v === 'cancel' || dlg._skipConfirm) return;
      if (!opts.editing && v !== 'delete') return;
      let what = 'cet élément'; try { if (opts.what) what = opts.what(); } catch (err) { /* nouvel élément */ }
      let ask = null;
      if (v === 'delete') ask = { title: `Supprimer ${what} ?`, text: (opts.deleteText && opts.editing ? opts.deleteText() + ' ' : '') + 'Cette action est définitive.', ok: 'Supprimer', danger: true };
      else if (opts.editing && formSnapshot(form) !== dlg._snapshot) ask = { title: 'Enregistrer les modifications ?', text: `Tu modifies ${what}.`, ok: 'Enregistrer' };
      if (!ask) return;
      e.preventDefault();
      if (await confirmBox(ask.title, ask.text, ask.ok, ask.danger)) dlg.close(v);
    };
    dlg.returnValue = ''; dlg._skipConfirm = false;
    form.addEventListener('submit', guard);
    dlg.addEventListener('close', handler);
    openLayer(dlg);
    dlg._snapshot = formSnapshot(form); // pour détecter les modifications non enregistrées
  }

  function setOnly(dlg, mode) {
    dlg.querySelectorAll('[data-only]').forEach(el => {
      const show = el.dataset.only === mode;
      el.hidden = !show;
      el.querySelectorAll('input,select').forEach(i => { i.disabled = !show; });
    });
  }

  function openMove(type, accountId, existing) {
    const dlg = $('#dlg-move'); const f = $('#form-move'); f.reset();
    const m = existing || null;
    if (m) type = m.type;
    f.type.value = type;
    $('#move-title').textContent = m ? 'Modifier le mouvement' : type === 'in' ? 'Alimenter un compte' : type === 'out' ? 'Retirer d\'un compte' : 'Virement entre comptes';
    fillAccountSelect(f.accountId, m ? m.accountId : accountId || (type === 'transfer' ? 'lcl' : undefined));
    fillAccountSelect(f.toAccountId, type === 'transfer' ? (m ? m.toAccountId : state.accounts.find(a => a.id !== f.accountId.value)?.id) : undefined);
    f.label.required = type !== 'transfer';
    f.date.value = m ? m.date : today();
    if (m) { f.amount.value = m.amount; f.label.value = m.label; f.category.value = m.category; }
    setOnly(dlg, type === 'transfer' ? 'transfer' : 'none');
    openDialog(dlg, (rv, d) => {
      const amount = num(d.amount);
      if (amount <= 0) return toast('Montant invalide');
      if (type === 'transfer' && d.accountId === d.toAccountId) return toast('Choisissez deux comptes différents');
      const v = {
        date: d.date || today(), type, accountId: d.accountId,
        toAccountId: type === 'transfer' ? d.toAccountId : undefined,
        amount, label: (d.label || '').trim() || (type === 'transfer' ? 'Virement' : ''), category: (d.category || '').trim(),
      };
      if (m) Object.assign(m, v); else state.movements.push({ id: uid(), ...v });
      save(); toast(m ? 'Mouvement modifié' : 'Mouvement enregistré');
    }, { editing: !!m, what: () => `l'opération « ${m.label || 'Virement'} »` });
  }

  function openProvision(id) {
    const dlg = $('#dlg-prov'); const f = $('#form-prov'); f.reset();
    const p = id ? state.provisions.find(x => x.id === id) : null;
    fillAccountSelect(f.accountId, p?.accountId || 'lcl');
    f.id.value = p?.id || ''; f.name.value = p?.name || ''; f.target.value = p?.target || ''; f.due.value = p?.due || '';
    setOnly(dlg, p ? 'edit' : 'new');
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') {
        state.provisions = state.provisions.filter(x => x.id !== id); save(); return;
      }
      if (!d.name.trim()) return;
      if (p) Object.assign(p, { name: d.name.trim(), accountId: d.accountId, target: num(d.target), due: d.due || '' });
      else state.provisions.push({ id: uid(), name: d.name.trim(), accountId: d.accountId, target: num(d.target), saved: 0, due: d.due || '' });
      save();
    }, { editing: !!p, what: () => `la provision « ${p.name} »`, deleteText: () => `Les ${money(p.saved)} mis de côté redeviendront disponibles.` });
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
    fillAccountSelect(f.toAccountId, c?.toAccountId || state.accounts.find(a => a.id !== (c?.accountId || 'bourso'))?.id);
    f.kind.value = c?.kind || 'out';
    const syncKind = () => {
      const k = f.kind.value;
      f.toAccountId.closest('label').hidden = k !== 'transfer'; f.toAccountId.disabled = k !== 'transfer';
      $('#charge-acc-label').firstChild.textContent = k === 'in' ? 'Compte crédité' : 'Compte débité';
    };
    f.kind.onchange = syncKind;
    const syncFreq = () => {
      const once = f.freq.value === '0';
      f.day.closest('label').firstChild.textContent = once ? 'Jour ' : 'Jour du retrait ';
      f.since.closest('label').firstChild.textContent = once ? 'Mois ' : 'À partir du mois ';
    };
    f.freq.onchange = syncFreq;
    f.id.value = c?.id || ''; f.label.value = c?.label || ''; f.amount.value = c?.amount ?? '';
    f.day.value = c?.day || new Date().getDate(); f.freq.value = String(c?.freq ?? 1);
    f.since.value = c?.since || monthKey(); f.auto.checked = c ? c.auto : true;
    setOnly(dlg, c ? 'edit' : 'new');
    syncKind(); syncFreq();
    openDialog(dlg, (rv, d) => {
      if (rv === 'delete') { state.charges = state.charges.filter(x => x.id !== id); save(); return; }
      let kind = ['in', 'out', 'transfer'].includes(d.kind) ? d.kind : 'out';
      if (kind === 'transfer' && (!d.toAccountId || d.toAccountId === d.accountId)) { kind = 'out'; toast('Compte de destination identique : enregistré comme simple retrait'); }
      const v = { kind,
        label: d.label.trim(), amount: num(d.amount), accountId: d.accountId,
        day: Math.min(31, Math.max(1, parseInt(d.day, 10) || 1)), freq: [0, 1, 2, 3, 6, 12].includes(+d.freq) ? +d.freq : 1,
        since: /^\d{4}-\d{2}$/.test(d.since) ? d.since : monthKey(), auto: d.auto === 'on',
        toAccountId: kind === 'transfer' ? d.toAccountId : '',
      };
      if (c) Object.assign(c, v); else state.charges.push({ id: uid(), ...v, paid: {} });
      save(); runAutoCharges();
    }, { editing: !!c, what: () => `le mouvement programmé « ${c.label} »` });
  }

  function payCharge(id) {
    const c = state.charges.find(x => x.id === id); if (!c) return;
    const key = monthKey();
    c.paid[key] = recordCharge(c, today(), false); save(); toast(`${c.label} ${c.kind === 'transfer' ? 'viré' : c.kind === 'in' ? 'encaissé' : 'payé'}`);
  }
  async function unpayCharge(id) {
    const c = state.charges.find(x => x.id === id); if (!c) return;
    if (!await confirmBox(`Annuler « ${c.label} » ce mois-ci ?`, 'L\'opération enregistrée pour ce mois sera supprimée.', 'Annuler l\'opération', true)) return;
    const key = monthKey(); const mid = c.paid[key];
    state.movements = state.movements.filter(m => m.id !== mid);
    // Un retrait automatique annulé est marqué « ignoré » pour ne pas être recréé
    if (c.auto) c.paid[key] = 'skip'; else delete c.paid[key];
    save();
  }

  async function deleteMovement(id) {
    const m = state.movements.find(x => x.id === id); if (!m) return;
    if (!await confirmBox(`Supprimer « ${m.label || 'Virement'} » ?`, `${money(m.amount)} le ${fmtDate(m.date)}. Cette action est définitive.`, 'Supprimer', true)) return;
    state.movements = state.movements.filter(x => x.id !== id);
    for (const c of state.charges) for (const k of Object.keys(c.paid)) if (c.paid[k] === id) { if (c.auto) c.paid[k] = 'skip'; else delete c.paid[k]; }
    save();
  }

  function openMenu() {
    const dlg = $('#dlg-menu');
    const lb = state.meta.lastBackup;
    $('#backup-info').textContent = lb ? `Dernière sauvegarde : ${fmtDate(lb.slice(0, 10))} (il y a ${daysSince(lb)} j).` : 'Aucune sauvegarde pour l\'instant.';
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
    }, { editing: true, what: () => 'les paramètres des comptes' });
  }

  // ---------- sauvegarde ----------
  // Dans l'APK, le téléchargement de fichiers ne fonctionne pas : on écrit le
  // fichier puis on ouvre le menu Partager (Drive, Fichiers, mail…).
  async function download(name, text, type) {
    if (isNative) {
      try {
        const call = (plugin, method, opts) => (Cap.Plugins[plugin] && Cap.Plugins[plugin][method]) ? Cap.Plugins[plugin][method](opts) : Cap.nativePromise(plugin, method, opts);
        const r = await call('Filesystem', 'writeFile', { path: name, data: text, directory: 'CACHE', encoding: 'utf8' });
        await call('Share', 'share', { title: name, files: [r.uri], dialogTitle: 'Enregistrer ou envoyer' });
        return true;
      } catch (e) {
        if (/cancel/i.test(String(e && e.message))) return false;
        try { await navigator.clipboard.writeText(text); toast('Partage indisponible : contenu copié dans le presse-papiers'); return true; } catch (e2) { toast('Export impossible sur cet appareil'); return false; }
      }
    }
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a'); a.href = url; a.download = name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  }
  async function exportJson() {
    const ok = await download(`mesdepenses-sauvegarde-${today()}.json`, JSON.stringify(state, null, 2), 'application/json');
    if (ok) { state.meta.lastBackup = new Date().toISOString(); persist(); render(); toast('Sauvegarde exportée'); }
  }
  async function exportCsv() {
    const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const typeLbl = { in: 'Entrée', out: 'Sortie', transfer: 'Virement' };
    const rows = [['Date', 'Type', 'Compte', 'Vers', 'Montant', 'Motif', 'Catégorie']]
      .concat([...state.movements].sort((a, b) => a.date.localeCompare(b.date)).map(m => [
        m.date, typeLbl[m.type], accName(m.accountId), m.toAccountId ? accName(m.toAccountId) : '',
        String(m.type === 'out' ? -m.amount : m.amount).replace('.', ','), m.label, m.category,
      ]));
    const csv = '\ufeff' + rows.map(r => r.map(q).join(';')).join('\r\n');
    if (await download(`mesdepenses-mouvements-${today()}.csv`, csv, 'text/csv')) toast('Export CSV prêt (ouvrable dans Excel)');
  }
  async function importJson(file) {
    try {
      const data = JSON.parse(await file.text());
      if (!data || !Array.isArray(data.accounts)) throw new Error('format');
      if (!await confirmBox('Remplacer toutes les données ?', 'Les données actuelles seront remplacées par celles de la sauvegarde.', 'Remplacer', true)) return;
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
      if (!await confirmBox('Importer ces éléments ?', msg, 'Importer')) return;
      const haveC = new Set(state.charges.map(c => c.label.toLowerCase()));
      const haveP = new Set(state.provisions.map(p => p.name.toLowerCase()));
      for (const c of charges) if (!haveC.has(c.label.toLowerCase())) state.charges.push({ id: uid(), ...c, accountId: guessAccount(c.label), day: 1, freq: 1, auto: false, since: monthKey(), paid: {} });
      for (const p of provs) if (!haveP.has(p.name.toLowerCase())) state.provisions.push({ id: uid(), ...p, accountId: 'lcl', saved: 0, due: '' });
      save(); toast('Import Excel terminé : vérifiez les comptes associés');
    } catch (e) { toast(e.message || 'Import Excel impossible'); }
  }

  // ---------- événements ----------
  document.addEventListener('click', e => {
    const pt = e.target.closest('svg.line .pt');
    if (pt) {
      const svg = pt.closest('svg'); svg.querySelectorAll('.pt.on').forEach(g => g.classList.remove('on')); pt.classList.add('on');
      svg.nextElementSibling.innerHTML = `<strong>${pt.dataset.tip}</strong>`;
      return;
    }
    const b = e.target.closest('[data-action]'); if (!b) return;
    const { action, acc: accId, id } = b.dataset;
    switch (action) {
      case 'in': case 'out': return openMove(action, accId);
      case 'account-open': return openAccount(accId);
      case 'account-close': $('#dlg-account').close(); return;
      case 'account-history': {
        openAccountId = null; $('#dlg-account').close();
        $('#hist-filter').value = accId; $('#hist-month').value = 'all'; historyLimit = HISTORY_PAGE; renderHistory();
        $('#h-hist').scrollIntoView({ behavior: 'smooth', block: 'start' }); return;
      }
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
      case 'move-edit': { const m = state.movements.find(x => x.id === id); if (m) openMove(m.type, m.accountId, m); return; }
      case 'tab': return setTab(b.dataset.tab);
      case 'new-project': return openProjectForm();
      case 'project-open': return openProject(id);
      case 'project-close': $('#dlg-project').close(); return;
      case 'project-edit': return openProjectForm(id);
      case 'project-archive': return toggleArchive(id);
      case 'project-cash': return openProjectCash(id);
      case 'toggle-archived': showArchived = !showArchived; renderProjects(); return;
      case 'pexp-new': return openProjectExpense(id);
      case 'pexp-edit': return openProjectExpense(id, b.dataset.item);
      case 'pcontact-new': return openProjectContact(id);
      case 'pcontact-edit': return openProjectContact(id, b.dataset.item);
      case 'new-budget': return openBudget();
      case 'budget-edit': return openBudget(id);
      case 'export-csv': return exportCsv();
      case 'backup-dismiss': try { sessionStorage.setItem('mesdepenses.backupDismissed', '1'); } catch (e) { /* ignore */ } renderBackupBanner(); return;
      case 'new-alert': return openAlert();
      case 'alert-edit': return openAlert(id);
      case 'alert-toggle': {
        const al = state.alerts.find(x => x.id === id); if (!al) return;
        confirmBox(al.enabled ? 'Désactiver cette alerte ?' : 'Réactiver cette alerte ?', `${accName(al.accountId)} sous ${money(al.threshold)}`, al.enabled ? 'Désactiver' : 'Activer')
          .then(yes => { if (yes) { al.enabled = !al.enabled; al.triggered = false; save(); } });
        return;
      }
      case 'notif': return requestNotif();
      case 'check-update': return checkUpdate(true);
      case 'apply-update': return applyUpdate();
      case 'native-update': return retryNative();
      case 'allow-install': return allowInstall();
      case 'install-apk': location.href = b.dataset.url; return;
      case 'export': return exportJson();
      case 'import': return $('#file-json').click();
      case 'import-xlsx': return $('#file-xlsx').click();
      case 'reset':
        confirmBox('Effacer toutes les données ?', 'Tout sera supprimé de cet appareil. Pensez à exporter une sauvegarde avant.', 'Tout effacer', true).then(yes => {
          if (yes) { state = blankState(); $('#dlg-menu').close('cancel'); save(); toast('Données effacées'); }
        });
        return;
    }
  });
  $('#btn-menu').addEventListener('click', openMenu);
  $('#dashboard').addEventListener('keydown', e => { const c = e.target.closest('.dash-acc'); if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openAccount(c.dataset.acc); } });
  $('#accounts').addEventListener('keydown', e => { const c = e.target.closest('.acc'); if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openAccount(c.dataset.acc); } });
  $('#dlg-account').addEventListener('close', () => {
    openAccountId = null;
    if (history.state && history.state.fiche) history.back(); // retire l'entrée ajoutée à l'ouverture
  });
  $('#dlg-project').addEventListener('close', () => {
    openProjectId = null;
    if (history.state && history.state.fiche) history.back();
  });
  $('#projects').addEventListener('keydown', e => { const c = e.target.closest('.project'); if (c && e.target === c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProject(c.dataset.id); } });
  try { setTab(localStorage.getItem('mesdepenses.tab'), false); } catch (e) { /* ignore */ }
  try { history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }
  window.addEventListener('popstate', () => { for (const d of [$('#dlg-account'), $('#dlg-project')]) if (d.open) d.close(); });
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('close', () => setTimeout(syncVeil, 0)));
  $('#veil').addEventListener('click', () => { const t = topLayer(); if (t && (t.id === 'dlg-account' || t.id === 'dlg-project')) t.close(); });
  // Touche Entrée / « OK » du clavier dans un champ : le navigateur valide le formulaire avec son
  // premier bouton, qui est « Supprimer » (même caché). On valide avec « Enregistrer » à la place.
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || e.isComposing || !(e.target instanceof HTMLInputElement)) return;
    const form = e.target.form; if (!form || !form.closest('dialog')) return;
    const ok = form.querySelector('button[value=ok]:not([hidden])');
    e.preventDefault();
    if (ok && !ok.closest('[hidden]')) form.requestSubmit(ok);
  });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape') return;
    const t = topLayer(); if (!t) return;
    e.preventDefault(); if (t.id === 'dlg-confirm') t.close('cancel'); else t.close('cancel');
  });
  // Logo : retour à l'accueil, puis recherche et installation d'une mise à jour (appli Android)
  $('#home-link').addEventListener('click', async e => { e.preventDefault(); if (await goHome()) checkUpdate(true); });
  window.addEventListener('resize', syncHeaderHeight);
  $('#hist-filter').addEventListener('change', () => { historyLimit = HISTORY_PAGE; renderHistory(); });
  $('#hist-month').addEventListener('change', () => { historyLimit = HISTORY_PAGE; renderHistory(); });
  let searchTimer;
  $('#hist-search').addEventListener('input', e => { clearTimeout(searchTimer); searchTimer = setTimeout(() => { searchQ = norm(e.target.value.trim()); historyLimit = HISTORY_PAGE; renderHistory(); }, 150); });
  $('#ana-month').addEventListener('change', renderAnalyses);
  $('#hist-more').addEventListener('click', () => { historyLimit += HISTORY_PAGE; renderHistory(); });
  $('#file-json').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('#dlg-menu').close('cancel'); importJson(f); } });
  $('#file-xlsx').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) { $('#dlg-menu').close('cancel'); importXlsx(f); } });

  // Synchronise si l'app est ouverte dans deux onglets
  window.addEventListener('storage', e => { if (e.key === STORAGE_KEY) { state = load(); render(); } });

  // ---------- comportement d'appli Android ----------
  if (isNative) {
    const plugin = (name, method, opts) => {
      const P = Cap.Plugins && Cap.Plugins[name];
      if (P && typeof P[method] === 'function') return P[method](opts || {});
      return Cap.nativePromise(name, method, opts || {});
    };
    // Petite vibration au toucher, comme les applis Android
    const haptic = (style = 'LIGHT') => { plugin('Haptics', 'impact', { style }).catch(() => {}); };
    document.addEventListener('click', e => {
      if (e.target.closest('.bn, .btn.primary, .btn.danger-fill, .tab')) haptic();
    }, true);
    $('#bn-menu').addEventListener('click', openMenu);
    window.addEventListener('mdinsets', syncHeaderHeight);
    // Bouton « retour » d'Android : ferme la fenêtre ouverte, revient au premier onglet,
    // puis met l'appli en arrière-plan (comme les autres applis) au lieu de la fermer.
    let backBusy = false;
    async function onBack() {
      if (backBusy) return;
      const t = topLayer();
      if (t) {
        if (t.id === 'dlg-confirm' || t.id === 'dlg-ask') { t.close('cancel'); return; }
        if (isDirty(t)) {
          backBusy = true;
          try {
            const choice = await askSave();
            if (choice === 'save') {
              const form = t.querySelector('form'); const ok = form.querySelector('button[value=ok]');
              if (!form.checkValidity()) { form.reportValidity(); return; }
              t._skipConfirm = true; form.requestSubmit(ok);
            } else if (choice === 'discard') t.close('cancel');
          } finally { backBusy = false; }
          return;
        }
        t.close('cancel'); return;
      }
      if (currentTab !== 'banques') { setTab('banques'); window.scrollTo(0, 0); return; }
      plugin('App', 'minimizeApp').catch(() => {});
    }
    try {
      const App = Cap.Plugins && Cap.Plugins.App;
      if (App && App.addListener) App.addListener('backButton', onBack);
      else if (typeof Cap.addListener === 'function') Cap.addListener('App', 'backButton', onBack);
    } catch (e) { /* ancien APK sans le module : comportement par défaut */ }
  }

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

  function setVersion(v) { const el = $('#ver-badge'); if (!v) return; el.textContent = 'v' + String(v).replace(/^v/, ''); el.hidden = false; }
  async function webVersion() {
    let v = null;
    try { v = sessionStorage.getItem('mesdepenses.webVersion'); } catch (e) { /* ignore */ }
    if (!v) {
      const b = await fetch('build.json', { cache: 'no-store' }).then(r => r.ok ? r.json() : null).catch(() => null);
      v = b && b.version;
      if (!v) {
        const rel = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`).then(r => r.ok ? r.json() : null).catch(() => null);
        v = rel && rel.tag_name;
      }
      if (v) try { sessionStorage.setItem('mesdepenses.webVersion', v); } catch (e) { /* ignore */ }
    }
    setVersion(v);
  }
  async function initUpdater() {
    if (!isNative) {
      webVersion();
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
    setVersion(upd.current);
    try {
      const prev = localStorage.getItem('mesdepenses.lastVersion');
      if (upd.current && prev && prev !== upd.current && verNum(upd.current) > verNum(prev)) toast(`Application mise à jour (v${upd.current})`);
      if (upd.current) localStorage.setItem('mesdepenses.lastVersion', upd.current);
    } catch (e) { /* ignore */ }
    checkUpdate(false);
  }

  // Vérifie la dernière release et installe la mise à jour sans intervention :
  // - contenu seul : téléchargé puis appliqué en silence (au démarrage, ou dès
  //   que l'appli passe en arrière-plan) ;
  // - partie Android : l'appli télécharge elle-même la nouvelle APK et ouvre
  //   l'installeur ; Android demande alors une confirmation (obligatoire hors Play Store).
  const launchedAt = Date.now();
  function apkInstaller(method, opts) {
    const P = Cap.Plugins && Cap.Plugins.ApkInstaller;
    if (P && typeof P[method] === 'function') return P[method](opts || {});
    return Cap.nativePromise('ApkInstaller', method, opts || {});
  }
  // Dernière release : d'abord update.json servi par github.com (lu en natif, sans
  // la limite de 60 requêtes/heure de l'API GitHub, souvent atteinte en 4G où
  // beaucoup d'abonnés partagent la même adresse), sinon l'API en secours.
  async function latestRelease() {
    const Http = Cap.Plugins && Cap.Plugins.CapacitorHttp;
    if (Http && Http.get) {
      try {
        const r = await Http.get({ url: `https://github.com/${REPO}/releases/latest/download/update.json?t=${Date.now()}`, headers: { 'Cache-Control': 'no-cache' }, responseType: 'text' });
        if (r.status === 200) {
          const meta = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
          if (meta && meta.version) {
            const base = `https://github.com/${REPO}/releases/download/v${meta.version}/`;
            return { meta, asset: name => ({ name, browser_download_url: base + name }) };
          }
        }
      } catch (e) { /* on passe à l'API */ }
    }
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(res.status === 403 || res.status === 429 ? 'GitHub limite les vérifications, réessaie dans une heure' : `GitHub injoignable (${res.status})`);
    const rel = await res.json();
    const m = /<!--\s*meta\s*(\{[\s\S]*?\})\s*-->/.exec(rel.body || '');
    const meta = m ? JSON.parse(m[1]) : { version: String(rel.tag_name || '').replace(/^v/, '') };
    return { meta: m ? meta : { ...meta, noMeta: true }, asset: name => (rel.assets || []).find(a => a.name === name) };
  }
  async function checkUpdate(manual) {
    if (!isNative || upd.busy) return;
    if (!manual && Date.now() - upd.checkedAt < 3600e3) return;
    upd.busy = true; upd.checkedAt = Date.now();
    try {
      if (manual) toast('Recherche d\'une mise à jour…');
      const { meta, asset } = await latestRelease();
      const latest = meta && meta.version;
      if (!latest || verNum(latest) <= verNum(upd.current)) {
        if (manual) toast(`Vous avez la dernière version (${upd.current})`);
        return;
      }
      let myNative = null; try { myNative = localStorage.getItem(NATIVE_HASH_KEY); } catch (e) { /* ignore */ }
      const apk = asset('MesDepenses.apk'); const zip = asset('www.zip');
      if (meta.noMeta || !zip || (myNative && meta.nativeHash !== myNative)) {
        if (apk) await nativeUpdate(latest, apk.browser_download_url, meta && meta.apkSha256, manual);
        return;
      }
      if (!(upd.pending && upd.pending.version === latest)) {
        if (manual) toast(`Téléchargement de la version ${latest}…`);
        const bundle = await updater('download', { url: zip.browser_download_url, version: latest, checksum: meta.sha256 || undefined });
        await updater('next', { id: bundle.id });
        upd.pending = bundle;
      }
      // Juste après l'ouverture (rien en cours de saisie) : on applique tout de suite.
      const busyUi = [...document.querySelectorAll('dialog')].some(d => d.open);
      if (Date.now() - launchedAt < 8000 && !busyUi) applyUpdate();
      else if (manual) applyUpdate();
      // Sinon elle s'applique dès que l'appli passe en arrière-plan (voir visibilitychange).
    } catch (e) {
      if (manual) toast('Vérification impossible : ' + (e.message || 'erreur réseau'));
    } finally { upd.busy = false; }
  }
  async function nativeUpdate(version, url, sha256, manual) {
    let allowed = false;
    try { allowed = (await apkInstaller('canInstall')).allowed; } catch (e) {
      // Ancienne APK sans module d'installation : on ouvre le lien de téléchargement
      showUpdateBanner(`🆕 Version ${esc(version)} disponible. <button class="btn small primary" data-action="install-apk" data-url="${esc(url)}">Installer</button>`);
      return;
    }
    if (!allowed) {
      showUpdateBanner(`🆕 Version ${esc(version)} prête. Autorisez une fois « Mes Dépenses » à installer ses mises à jour. <button class="btn small primary" data-action="allow-install">Autoriser</button>`);
      return;
    }
    let tried = null; try { tried = sessionStorage.getItem('mesdepenses.apkTried'); } catch (e) { /* ignore */ }
    if (tried === version && !manual) {
      showUpdateBanner(`🆕 Version ${esc(version)} disponible. <button class="btn small primary" data-action="native-update">Installer</button>`);
      return;
    }
    try { sessionStorage.setItem('mesdepenses.apkTried', version); } catch (e) { /* ignore */ }
    persist();
    showUpdateBanner(`⬇︎ Mise à jour ${esc(version)} en cours de téléchargement…`);
    let listener = null;
    try {
      if (Cap.Plugins.ApkInstaller && Cap.Plugins.ApkInstaller.addListener) {
        listener = await Cap.Plugins.ApkInstaller.addListener('progress', p => showUpdateBanner(`⬇︎ Mise à jour ${esc(version)} : ${p.percent} %`));
      }
      await apkInstaller('downloadAndInstall', { url, sha256: sha256 || '' });
      showUpdateBanner(`🆕 Confirmez l'installation de la version ${esc(version)}. <button class="btn small" data-action="native-update">Relancer</button>`);
    } catch (e) {
      showUpdateBanner(`⚠︎ Mise à jour ${esc(version)} interrompue (${esc(e.message || 'erreur')}). <button class="btn small primary" data-action="native-update">Réessayer</button>`);
    } finally { if (listener && listener.remove) listener.remove(); }
    upd.native = { version, url, sha256 };
  }
  async function retryNative() {
    if (!upd.native) { upd.checkedAt = 0; return checkUpdate(true); }
    const { version, url, sha256 } = upd.native;
    try { sessionStorage.removeItem('mesdepenses.apkTried'); } catch (e) { /* ignore */ }
    return nativeUpdate(version, url, sha256, true);
  }
  async function allowInstall() {
    try { await apkInstaller('openInstallSettings'); } catch (e) { /* ignore */ }
    showUpdateBanner('Une fois l\'autorisation donnée, revenez dans l\'appli : la mise à jour se lancera.');
    upd.checkedAt = 0; // revérifie au retour
  }
  async function applyUpdate() {
    if (!upd.pending) return;
    persist();
    try { await updater('set', { id: upd.pending.id }); } catch (e) { /* appliquée au prochain lancement */ }
  }

  render(); syncHeaderHeight();
  runAutoCharges();
  checkAlerts();
  initUpdater();
  refreshNativePerm();
  // Au retour sur l'appli (téléphone en veille, onglet en arrière-plan)
  document.addEventListener('visibilitychange', () => { if (document.hidden) { if (upd.pending) applyUpdate(); return; } state = load(); runAutoCharges(); checkAlerts(); render(); checkUpdate(false); });
})();
