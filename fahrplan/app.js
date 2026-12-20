// Soll-Fahrplan aus der GTFS-Datenbank, ohne API (GTFS/fahrplan.php). Abfahrts-/Ankunftstafel und Trip.
import { initDidokSources, resolveAbbreviations } from '../script/didok-sources.js';
import { getLineType, gtfsLine } from '../shared/line-type.js';

const ENDPOINT = '../GTFS/fahrplan.php';
const PAGE = 40;

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const nowTime = `${pad(now.getHours())}:${pad(now.getMinutes())}`;
const params = new URLSearchParams(location.search);

const state = {
    station: params.get('station') || '',
    date: params.get('date') || today,
    time: params.get('time') || nowTime,
    mode: params.get('mode') === 'arr' ? 'arr' : 'dep',
    filter: params.get('filter') || '',
    limit: PAGE,
    hl: params.get('hl') || '',
    trip: params.get('trip') || '',
    tripId: params.get('id') || '',
};
let availableWindow;
let availableWindowPromise;

async function load(query) {
    const response = await fetch(`${ENDPOINT}?${new URLSearchParams(query)}`);
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data;
}

const note = (text) => `<div class="fp-note">${esc(text)}</div>`;
const fmtDate = (iso) => iso.split('-').reverse().join('.');
const weekday = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('de-CH', { weekday: 'short', day: '2-digit', month: '2-digit' });

function shift(date, time, minutes) {
    const d = new Date(`${date}T${time}:00`);
    d.setMinutes(d.getMinutes() + minutes);
    return [`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, `${pad(d.getHours())}:${pad(d.getMinutes())}`];
}

function pushState(replace = false) {
    const q = state.trip || state.tripId
        ? state.trip ? { trip: state.trip, date: state.date, time: state.time } : { id: state.tripId, date: state.date, time: state.time }
        : {
            station: state.station,
            date: state.date,
            time: state.time,
            mode: state.mode,
            ...(state.filter ? { filter: state.filter } : {}),
            ...(state.hl ? { hl: state.hl } : {}),
            ...(cmp.on ? {
                compare: '1',
                date2: $('fp-date2').value,
                diffonly: $('fp-diffonly').checked ? '1' : '0',
                ...(cmpHidden.size ? { hidden: [...cmpHidden].sort().join(',') } : {}),
            } : {}),
        };
    const url = `?${new URLSearchParams(q)}`;
    if (location.search !== url) history[replace ? 'replaceState' : 'pushState'](null, '', url);
}

function syncForm() {
    $('fp-station').value = state.station;
    state.date = constrainDate(state.date);
    $('fp-date').value = state.date;
    $('fp-time').value = state.time;
    $('fp-filter').value = state.filter;
    document.querySelectorAll('.fp-modes [data-mode]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === state.mode)));
}

function constrainDate(date) {
    const value = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : today;
    if (!availableWindow) return value;
    return value < availableWindow.from ? availableWindow.from : value > availableWindow.to ? availableWindow.to : value;
}

function initDateWindow() {
    if (!availableWindowPromise) {
        availableWindowPromise = load({ meta: '1' }).then(({ window }) => {
            if (!window?.from || !window?.to || window.from > window.to) {
                throw new Error('Für den Offline-Fahrplan sind keine verfügbaren Daten vorhanden.');
            }
            availableWindow = window;
            ['fp-date', 'fp-date2'].forEach((id) => {
                const input = $(id);
                input.min = window.from;
                input.max = window.to;
                input.disabled = false;
            });
            state.date = constrainDate(state.date);
            syncForm();
            return window;
        });
    }
    return availableWindowPromise;
}

function badgeData(row) {
    const { category, line } = gtfsLine({ shortName: row.line, routeDesc: row.routeDesc, routeType: row.routeType });
    const type = getLineType({ category, line, operatorRef: row.agencyId, operatorName: row.operator });
    const typeCategory = category.replace(/[0-9\s]/g, '').trim().toUpperCase();
    const dataLine = type === `${typeCategory}${line.toUpperCase()}` ? '' : line;
    let label = line;
    if (category && !line.startsWith(category)) label = `${category}${line}`;
    if (type === 'VBZ-18') label = 'S18';
    return { type, dataLine, label: label || row.number, category, line };
}

function badge(row) {
    const { type, dataLine, label } = badgeData(row);
    return `<span class="line-badge" operator="${esc(row.operator)}" data-type="${esc(type)}" data-line="${esc(dataLine)}">${esc(label)}</span>`;
}

const tripKey = (row) => row.sjyid || `id:${row.id}`;
const tripQuery = (row) => row.sjyid ? `trip=${encodeURIComponent(row.sjyid)}` : `id=${row.id}`;
const tripHref = (row) => `?${tripQuery(row)}&date=${encodeURIComponent(row.tripDate || state.date)}&time=${encodeURIComponent(row.time || state.time)}`;
const linkedBadge = (row) => `<a class="fp-trip-link" href="${esc(tripHref(row))}" aria-label="Fahrt ${esc(row.number)} öffnen">${badge(row)}</a>`;
const normalizeFilter = (value) => String(value ?? '').trim().toLocaleLowerCase('de-CH').normalize('NFD').replace(/[\u0300-\u036f]/g, '');

function matchesTextFilter(row) {
    if (!row) return false;
    const query = normalizeFilter(state.filter);
    if (!query) return true;
    const { category, line, label } = badgeData(row);
    return [row.number, line, label, category, row.destination, row.operator, row.operatorName, row.agencyId, row.operatorRef]
        .some((value) => normalizeFilter(value).includes(query));
}

function renderTripChain(stops) {
    const last = stops.length - 1;
    const rows = stops.map((s, i) => {
        const cls = ['formation-stop', i === 0 ? 'formation-stop--first' : '', i === last ? 'formation-stop--last' : ''].filter(Boolean).join(' ');
        const arr = i === 0 ? '' : `<div class="time-row"><span class="ps-time ps-time--arr">${esc(s.arrival)}</span></div>`;
        const dep = i === last ? '' : `<div class="time-row"><span class="ps-time ps-time--dep">${esc(s.departure)}</span></div>`;
        const noteText = !s.pickup && !s.dropoff ? '<small class="no-stop">kein Halt</small>' : !s.pickup && i !== last ? '<small class="no-stop">nur Aussteigen</small>' : !s.dropoff && i !== 0 ? '<small class="no-stop">nur Einsteigen</small>' : '';
        return `<section class="${cls}" data-name="${esc(s.name)}" data-date="${esc(i === 0 ? s.departureDate : s.arrivalDate)}" data-time="${esc(i === 0 ? s.departure : s.arrival)}">
            <div class="formation-stop-row">
                <span class="chain-times">${arr}${dep}</span>
                <span class="chain-marker"><span class="chain-dot"></span></span>
                <span class="chain-stop-text"><span class="stop-name">${esc(s.name)}</span>${noteText}</span>
                <span class="chain-quay">${s.track ? `<span class="current-quay">${esc(s.track)}</span>` : ''}</span>
                <span></span>
            </div>
        </section>`;
    }).join('');
    return `<div class="stop-chain stop-chain--board fp-trip-chain">${rows}</div>`;
}

let expandedRow = null;
let expansionSequence = 0;

function closeExpandedRow() {
    expansionSequence++;
    if (!expandedRow) return;
    const chainRow = expandedRow.nextElementSibling;
    if (chainRow?.classList.contains('fp-chain-row')) chainRow.remove();
    expandedRow.classList.remove('fp-expanded');
    expandedRow = null;
}

async function toggleRow(row) {
    if (expandedRow === row) {
        closeExpandedRow();
        return;
    }
    closeExpandedRow();
    const request = ++expansionSequence;
    const chainRow = document.createElement('tr');
    chainRow.className = 'fp-chain-row';
    chainRow.innerHTML = `<td colspan="4">${note('Lade Fahrt…')}</td>`;
    row.after(chainRow);
    expandedRow = row;
    row.classList.add('fp-expanded');

    const query = new URLSearchParams(row.dataset.q);
    const trip = query.get('trip');
    try {
        const data = await load(trip
            ? { sjyid: trip, date: row.dataset.date }
            : { id: query.get('id'), date: row.dataset.date });
        if (expandedRow !== row || request !== expansionSequence) return;
        state.tripKey = tripKey(data.trip);
        chainRow.innerHTML = `<td colspan="4">${renderTripChain(data.stops)}</td>`;
    } catch (error) {
        if (expandedRow !== row || request !== expansionSequence) return;
        chainRow.innerHTML = `<td colspan="4">${note(error.message)}</td>`;
    }
}

// ---------- Tafel ----------
const cmp = { on: false };
let boardRows = [];

function renderBoard() {
    closeExpandedRow();
    const rows = boardRows.filter(matchesTextFilter);
    if (!rows.length) {
        const message = state.filter && boardRows.length
            ? `Keine Fahrten für „${state.filter}“ gefunden.`
            : `Keine ${state.mode === 'dep' ? 'Abfahrten' : 'Ankünfte'} ab ${state.time} am ${fmtDate(state.date)}.`;
        $('fp-view').innerHTML = note(message)
            + `<button type="button" class="fp-more" data-act="earlier">↑ Früher</button>`;
        return;
    }
    let previous = state.date;
    const body = rows.map((r) => {
        const day = r.date !== previous ? `<tr class="fp-day"><td colspan="4">${esc(weekday(r.date))}</td></tr>` : '';
        previous = r.date;
        const other = state.mode === 'dep' ? (r.arrival ? `an ${r.arrival}` : '') : (r.departure ? `ab ${r.departure}` : '');
        const restrict = state.mode === 'dep' && !r.boarding ? 'nur Aussteigen' : state.mode === 'arr' && !r.alighting ? 'nur Einsteigen' : '';
        return `${day}<tr class="fp-row ${state.hl && tripKey(r) === state.hl ? 'fp-hl' : ''}" data-q="${esc(tripQuery(r))}" data-date="${esc(r.tripDate)}">
            <td class="fp-time">${esc(r.time)}${other ? `<small>${esc(other)}</small>` : ''}</td>
            <td class="fp-line">${linkedBadge(r)}<small>${esc(r.number)}</small></td>
            <td class="fp-dest">${esc(r.destination)}${restrict ? `<small>${restrict}</small>` : ''}${r.operator ? `<small>${esc(r.operator)}</small>` : ''}</td>
            <td class="fp-track">${esc(r.track)}</td>
        </tr>`;
    }).join('');
    $('fp-view').innerHTML = `<button type="button" class="fp-more" data-act="earlier">↑ Früher</button>
        <table class="fp-table"><tbody>${body}</tbody></table>
        <button type="button" class="fp-more" data-act="later">↓ Später</button>`;
    $('fp-view').querySelector('.fp-hl')?.scrollIntoView({ block: 'center' });
}

async function showBoard(push = true) {
    await initDateWindow();
    closeExpandedRow();
    $('fp-filter-bar').hidden = !state.station;
    if (!state.station) { $('fp-view').innerHTML = note('Bahnhof wählen, Datum und Zeit setzen, GO.'); return; }
    syncForm();
    if (cmp.on) return showCompare(push);
    if (push) pushState();
    $('fp-view').innerHTML = note('Lade Fahrplan…');
    const data = await load({ station: state.station, date: state.date, time: state.time, mode: state.mode, limit: state.limit });
    boardRows = data.rows;
    renderBoard();
}

// ---------- Trip ----------
async function showTrip(push = true) {
    await initDateWindow();
    closeExpandedRow();
    $('fp-filter-bar').hidden = true;
    syncForm();
    if (push) pushState();
    $('fp-view').innerHTML = note('Lade Fahrt…');
    const data = await load(state.trip ? { sjyid: state.trip, date: state.date } : { id: state.tripId, date: state.date });
    const t = data.trip;
    state.tripKey = tripKey({ sjyid: t.sjyid, id: t.id });
    $('fp-view').innerHTML = `<div class="fp-trip-head">
            <button type="button" class="fp-back" data-act="back">‹ Zurück</button>
            ${badge({ line: t.line, number: t.number, agencyId: t.agencyId, operator: t.operator })}
            <span class="fp-dest-title">${esc(t.number)} nach ${esc(t.destination)}</span>
            <small>${esc(t.operator)} · ${esc(weekday(data.date))} · Soll-Fahrplan</small>
        </div>
        ${renderTripChain(data.stops)}`;
}

// ---------- Eingabe ----------
let timer;
let search = 0;

function closeDropdown() {
    clearTimeout(timer);
    search++;
    $('fp-dropdown').hidden = true;
}

async function suggest(q) {
    const id = ++search;
    await initDidokSources();
    const query = new URLSearchParams({ q });
    for (const name of resolveAbbreviations(q)) query.append('exact[]', name);
    const { matches, names } = await load(query);
    if (id !== search) return null;
    const item = (name, code = '') => `<li data-name="${esc(name)}"><span>${esc(name)}</span><span class="fp-code">${esc(code)}</span></li>`;
    $('fp-dropdown').innerHTML = matches.map((n) => item(n, q.toUpperCase())).join('') + names.map((n) => item(n)).join('');
    $('fp-dropdown').hidden = !matches.length && !names.length;
    return [...matches, ...names];
}

const fail = (error) => { $('fp-view').innerHTML = note(error.message); };

function openBoard(station) {
    state.trip = '';
    state.tripId = '';
    state.station = station;
    state.date = $('fp-date').value || today;
    state.time = $('fp-time').value || '00:00';
    state.limit = PAGE;
    state.hl = '';
    showBoard().catch(fail);
}

function choose(name) {
    closeDropdown();
    $('fp-station').value = name;
    $('fp-station').blur();
    openBoard(name);
}

$('fp-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = $('fp-station').value.trim();
    if (!value) {
        if (state.trip || state.tripId) {
            state.date = $('fp-date').value || state.date;
            state.time = $('fp-time').value || state.time;
            showTrip().catch(fail);
        }
        return;
    }
    closeDropdown();
    if (value === state.station) return openBoard(value);
    try {
        const found = await suggest(value);
        if (found) choose(found.find((n) => n.toLowerCase() === value.toLowerCase()) || found[0] || value);
    } catch (error) { fail(error); }
});

$('fp-station').addEventListener('input', (event) => {
    closeDropdown();
    const q = event.target.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(() => suggest(q).catch(fail), 250);
});

$('fp-dropdown').addEventListener('click', (event) => {
    const item = event.target.closest('li');
    if (item) choose(item.dataset.name);
});

document.addEventListener('click', (event) => {
    if (!event.target.closest('.fp-search, .fp-form button')) closeDropdown();
});

document.querySelector('.fp-modes').addEventListener('click', (event) => {
    const button = event.target.closest('[data-mode]');
    if (!button || state.mode === button.dataset.mode) return;
    state.mode = button.dataset.mode;
    state.limit = PAGE;
    state.trip = '';
    state.tripId = '';
    state.date = $('fp-date').value || state.date;
    state.time = $('fp-time').value || state.time;
    showBoard().catch(fail);
});

$('fp-view').addEventListener('click', (event) => {
    const more = event.target.closest('[data-act]');
    if (more) {
        if (more.dataset.act === 'back') return history.back();
        if (more.dataset.act === 'later') state.limit += PAGE;
        else [state.date, state.time] = shift(state.date, state.time, -60);
        showBoard().catch(fail);
        return;
    }
    if (event.target.closest('.fp-trip-link')) return;
    const row = event.target.closest('.fp-row');
    if (row) {
        toggleRow(row);
        return;
    }
    // Unterwegshalt: Tafel dieses Halts ab Ankunft der Fahrt, die Fahrt ist markiert
    const stop = event.target.closest('.fp-trip-chain .formation-stop');
    if (stop) {
        state.hl = state.tripKey;
        state.trip = '';
        state.tripId = '';
        state.station = stop.dataset.name;
        state.date = stop.dataset.date;
        state.mode = stop.classList.contains('formation-stop--first') ? 'dep' : 'arr';
        [state.date, state.time] = shift(stop.dataset.date, stop.dataset.time, -15);
        state.limit = PAGE;
        showBoard().catch(fail);
    }
});

window.addEventListener('popstate', () => {
    const p = new URLSearchParams(location.search);
    state.station = p.get('station') || '';
    state.date = p.get('date') || today;
    state.time = p.get('time') || nowTime;
    state.mode = p.get('mode') === 'arr' ? 'arr' : 'dep';
    state.filter = p.get('filter') || '';
    state.hl = p.get('hl') || '';
    state.trip = p.get('trip') || '';
    state.tripId = p.get('id') || '';
    state.limit = PAGE;
    setCompare(p.get('compare') === '1');
    restoreCompareFilters(p);
    if (cmp.on && p.has('date2')) $('fp-date2').value = constrainDate(p.get('date2'));
    if (cmp.on) showCompare(false).catch(fail);
    else (state.trip || state.tripId ? showTrip(false) : showBoard(false)).catch(fail);
});

function tick() { $('live-clock').textContent = new Date().toLocaleTimeString('de-CH'); }
tick();
setInterval(tick, 1000);
$('btn-home').addEventListener('click', () => { location.href = '../'; });

// ---------- Tagesvergleich ----------
// Gleiche Tafel an zwei Tagen: Zeitfenster von der Zeit bis 23:59, Zuordnung über Zugnummer und Betreiber.
function cmpRows(rows) {
    const seen = new Map();
    const out = new Map();
    for (const r of rows) {
        const base = `${r.number}|${r.agencyId}`;
        const n = (seen.get(base) || 0) + 1;
        seen.set(base, n);
        out.set(`${base}|${n}`, r);
    }
    return out;
}

// Farben wie bei den Abweichungen: rot = fährt nicht, grün = Zusatzzug, orange = andere Zeit (später), blau = früher, gelb = Gleis
const CMP_KINDS = {
    'only-a': 'Nur am ersten Tag',
    'only-b': 'Nur am zweiten Tag',
    renumbered: 'Andere Zugnummer (vermutet)',
    destination: 'Anderes Fahrtziel',
    later: 'Später am zweiten Tag',
    earlier: 'Früher am zweiten Tag',
    track: 'Anderes Gleis',
    same: 'Gleich',
};
const cmpHidden = new Set();
function restoreCompareFilters(query) {
    $('fp-diffonly').checked = query.get('diffonly') !== '0';
    cmpHidden.clear();
    (query.get('hidden') || '').split(',').forEach((kind) => {
        if (Object.prototype.hasOwnProperty.call(CMP_KINDS, kind)) cmpHidden.add(kind);
    });
}
let cmpItems = [];
let cmpDates = ['', ''];

function renderCompare() {
    closeExpandedRow();
    const [d1, d2] = cmpDates;
    const kindsOf = (i) => i.kinds;
    const present = Object.keys(CMP_KINDS).filter((k) => cmpItems.some((i) => kindsOf(i).includes(k)));
    const resetHidden = cmpHidden.size ? '<button type="button" class="fp-leg" data-clear-hidden>Alle einblenden</button>' : '';
    const legend = resetHidden + present.map((k) => `<button type="button" class="fp-leg" data-kind="${k}" aria-pressed="${!cmpHidden.has(k)}"><span class="fp-sw fp-sw-${k}"></span>${CMP_KINDS[k]} (${cmpItems.filter((i) => kindsOf(i).includes(k)).length})</button>`).join('');
    const diffOnly = $('fp-diffonly').checked;
    const shown = cmpItems.filter((i) => (!diffOnly || !i.kinds.includes('same')) && i.kinds.some((k) => !cmpHidden.has(k)))
        .filter((i) => matchesTextFilter(i.x || i.y) || matchesTextFilter(i.y));
    const cell = (r, other, side) => {
        if (!r) return '–';
        const timeDiff = other && r.time !== other.time;
        const trackDiff = other && r.track !== other.track;
        const timeCls = timeDiff ? (side === 'b' ? (r.time > other.time ? 'fp-t-later' : 'fp-t-earlier') : 'fp-t-old') : '';
        return `<span class="${timeCls}">${esc(r.time)}</span><small>${r.track ? `<span class="${trackDiff ? 'fp-tr-diff' : ''}">Gl. ${esc(r.track)}</span>` : ''}</small>`;
    };
    const body = shown.map(({ x, y, kinds }) => {
        const r = x || y;
        const operatorNames = [...new Set([x?.operator, y?.operator].filter(Boolean))].join(' · ');
        const operatorRefs = [...new Set([x?.agencyId, y?.agencyId].filter(Boolean))].join(' · ');
        const lineX = x ? badgeData(x).label : '';
        const lineY = y ? badgeData(y).label : '';
        const lineChanged = kinds.includes('renumbered') && lineX !== lineY;
        const lineContent = lineChanged
            ? `<span class="fp-line-change">${linkedBadge(x)}<span>→</span>${linkedBadge(y)}</span>`
            : linkedBadge(r);
        const destination = x && y && x.destination !== y.destination
            ? `${x.destination} → ${y.destination}`
            : r.destination;
        return `<tr class="fp-row fp-k-${kinds[0]}" data-q="${esc(tripQuery(r))}" data-date="${esc(r.tripDate)}" data-operator-name="${esc(operatorNames)}" data-operator-ref="${esc(operatorRefs)}">
            <td class="fp-line">${lineContent}<small>${kinds[0] === 'renumbered' ? `${esc(x.number)} → ${esc(y.number)}` : esc(r.number)}</small></td>
            <td class="fp-dest">${esc(destination)}</td>
            <td class="fp-a">${cell(x, y, 'a')}</td>
            <td class="fp-b">${cell(y, x, 'b')}</td>
        </tr>`;
    }).join('');
    $('fp-view').innerHTML = `<div class="fp-cmp-sum">${esc(state.station)}: ${esc(fmtDate(d1))} gegen ${esc(fmtDate(d2))}</div>
        <div class="fp-legend">${legend}</div>
        <table class="fp-table fp-cmp"><thead><tr><td></td><td></td><td class="fp-a">${esc(fmtDate(d1).slice(0, 5))}</td><td class="fp-b">${esc(fmtDate(d2).slice(0, 5))}</td></tr></thead>
        <tbody>${body || `<tr><td colspan="4">${note(state.filter ? `Keine Fahrten für „${state.filter}“ gefunden.` : 'Keine Unterschiede.')}</td></tr>`}</tbody></table>`;
}

async function showCompare(push = true) {
    await initDateWindow();
    syncForm();
    $('fp-filter-bar').hidden = !state.station;
    const date2Input = $('fp-date2');
    if (!date2Input.value) { $('fp-view').innerHTML = note('Vergleichstag wählen.'); return; }
    const date2 = constrainDate(date2Input.value);
    date2Input.value = date2;
    if (!state.station) { $('fp-view').innerHTML = note('Bahnhof wählen.'); return; }
    if (push) pushState();
    $('fp-view').innerHTML = note('Lade Vergleich…');
    const q = { station: state.station, time: state.time, until: '23:59', mode: state.mode, limit: 1500 };
    const [a, b] = await Promise.all([load({ ...q, date: state.date }), load({ ...q, date: date2 })]);
    const A = cmpRows(a.rows);
    const B = cmpRows(b.rows);
    cmpDates = [state.date, date2];
    const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    for (const [key, x] of [...A]) {
        const y = B.get(key);
        if (!y || Math.abs(minutes(x.time) - minutes(y.time)) <= 20) continue;
        A.delete(key);
        B.delete(key);
        A.set(`${key}|a`, x);
        B.set(`${key}|b`, y);
    }

    // Gleiche Linie oder gleiches Ziel plus gleiches EVU und höchstens 20 Minuten bilden Kandidaten.
    const onlyA = [...A.keys()].filter((k) => !B.has(k));
    const onlyB = [...B.keys()].filter((k) => !A.has(k));
    const candidates = [];
    for (const ka of onlyA) for (const kb of onlyB) {
        const x = A.get(ka);
        const y = B.get(kb);
        if (x.number === y.number || x.agencyId !== y.agencyId) continue;
        const sameLine = badgeData(x).label === badgeData(y).label;
        const sameDestination = Boolean(x.destination && y.destination && x.destination === y.destination);
        if (!sameLine && !sameDestination) continue;
        const dt = Math.abs(minutes(x.time) - minutes(y.time));
        if (dt > 20) continue;
        const linePenalty = sameLine ? 0 : 30;
        const destinationPenalty = sameDestination ? 0 : 30;
        candidates.push({ ka, kb, score: dt + linePenalty + destinationPenalty + (x.track === y.track ? 0 : 5) });
    }
    candidates.sort((p, q2) => p.score - q2.score);
    const renamed = new Map();
    const usedB = new Set();
    for (const c of candidates) {
        if (renamed.has(c.ka) || usedB.has(c.kb)) continue;
        renamed.set(c.ka, c.kb);
        usedB.add(c.kb);
    }
    cmpItems = [...new Set([...A.keys(), ...B.keys()])].filter((k) => !usedB.has(k)).map((k) => {
        if (renamed.has(k)) {
            const x = A.get(k);
            const y = B.get(renamed.get(k));
            const kinds = ['renumbered'];
            if (x.destination !== y.destination) kinds.push('destination');
            if (x.time !== y.time) kinds.push(y.time > x.time ? 'later' : 'earlier');
            if (x.track !== y.track) kinds.push('track');
            return { x, y, kinds, sort: x.time };
        }
        const x = A.get(k);
        const y = B.get(k);
        const kinds = [];
        if (!y) kinds.push('only-a');
        else if (!x) kinds.push('only-b');
        else {
            if (x.destination !== y.destination) kinds.push('destination');
            if (x.time !== y.time) kinds.push(y.time > x.time ? 'later' : 'earlier');
            if (x.track !== y.track) kinds.push('track');
            if (!kinds.length) kinds.push('same');
        }
        return { x, y, kinds, sort: (x || y).time };
    }).sort((p, q2) => p.sort.localeCompare(q2.sort));
    renderCompare();
}

function setCompare(on) {
    cmp.on = on;
    $('fp-compare').setAttribute('aria-pressed', String(on));
    $('fp-date2').hidden = !on;
    document.querySelector('.fp-diffonly').hidden = !on;
    if (on && !$('fp-date2').value) $('fp-date2').value = constrainDate(shift($('fp-date').value || state.date, '12:00', 7 * 1440)[0]);
}

$('fp-compare').addEventListener('click', () => {
    setCompare(!cmp.on);
    if (cmp.on) {
        state.date = $('fp-date').value || state.date;
        state.time = $('fp-time').value || '00:00';
        showCompare().catch(fail);
    } else showBoard().catch(fail);
});
$('fp-diffonly').addEventListener('change', () => {
    renderCompare();
    if (cmp.on) pushState();
});
$('fp-view').addEventListener('click', (event) => {
    const resetButton = event.target.closest('[data-clear-hidden]');
    if (resetButton) {
        cmpHidden.clear();
        pushState();
        renderCompare();
        return;
    }
    const button = event.target.closest('.fp-leg[data-kind]');
    if (!button) return;
    if (!cmpHidden.delete(button.dataset.kind)) cmpHidden.add(button.dataset.kind);
    pushState();
    renderCompare();
});
$('fp-date2').addEventListener('change', () => showCompare().catch(fail));
$('fp-date').addEventListener('change', () => {
    if (!cmp.on) return;
    state.date = $('fp-date').value || state.date;
    showCompare().catch(fail);
});
$('fp-time').addEventListener('change', () => {
    if (!cmp.on) return;
    state.time = $('fp-time').value || state.time;
    showCompare().catch(fail);
});
$('fp-filter').addEventListener('input', () => {
    state.filter = $('fp-filter').value.trim();
    if (cmp.on) renderCompare();
    else renderBoard();
    pushState(true);
});
$('fp-filter-clear').addEventListener('click', () => {
    $('fp-filter').value = '';
    state.filter = '';
    if (cmp.on) renderCompare();
    else renderBoard();
    pushState(true);
});


async function initialize() {
    await initDateWindow();
    initDidokSources();
    syncForm();
    if (params.get('compare') === '1') {
        setCompare(true);
        $('fp-date2').value = constrainDate(params.get('date2') || $('fp-date2').value);
        restoreCompareFilters(params);
        showCompare(false).catch(fail);
        return;
    }
    (state.trip || state.tripId ? showTrip(false) : showBoard(false)).catch(fail);
}
initialize().catch(fail);
