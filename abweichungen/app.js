// Abweichungen vom Soll je Betriebspunkt: Monatskalender und Tagesliste (GTFS/abweichungen.php).
import { initDidokSources, resolveAbbreviations } from '../script/didok-sources.js';

const ENDPOINT = '../GTFS/abweichungen.php';
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
// Reihenfolge = Gewicht, die erste vorhandene Art färbt den Tag
const KINDS = { missing: 'Fährt nicht', stops: 'Halt geändert', extra: 'Zusatzzug', times: 'Zeit', tracks: 'Gleis' };

const $ = (id) => document.getElementById(id);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const pad = (n) => String(n).padStart(2, '0');
const now = new Date();
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const params = new URLSearchParams(location.search);
const state = { station: params.get('station') || '', date: params.get('date') || today, month: '', window: {}, hidden: new Set(), trains: [] };

async function load(query) {
    const response = await fetch(`${ENDPOINT}?${new URLSearchParams(query)}`);
    const data = await response.json();
    if (data.error) throw new Error(data.error);
    return data;
}

const note = (text) => `<div class="vt-note">${esc(text)}</div>`;

async function showMonth() {
    const { station, month } = state;
    $('ab-calendar').innerHTML = note('Lade Kalender…');
    const data = await load({ station, month });
    if (month !== state.month || station !== state.station) return;
    state.window = data.window;
    const [year, m] = month.split('-').map(Number);
    const offset = (new Date(Date.UTC(year, m - 1, 1)).getUTCDay() + 6) % 7;
    const cells = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((d) => `<span class="vt-head">${d}</span>`);
    for (let i = 0; i < offset; i++) cells.push('<span class="vt-empty"></span>');
    for (let d = 1; d <= new Date(Date.UTC(year, m, 0)).getUTCDate(); d++) {
        const date = `${month}-${pad(d)}`;
        const counts = data.days[date] || {};
        const kinds = Object.keys(KINDS).filter((k) => counts[k]);
        const total = kinds.reduce((sum, k) => sum + counts[k], 0);
        const out = date < data.window.from || date > data.window.to;
        const cls = ['vt-day', out ? 'vt-out' : 'vt-on', kinds[0] ? `vt-dev-${kinds[0]}` : '',
            date === state.date ? 'vt-marked' : '', date === today ? 'vt-today' : ''].join(' ');
        const title = kinds.map((k) => `${KINDS[k]}: ${counts[k]}`).join(', ');
        cells.push(`<button type="button" class="${cls}" data-date="${date}" title="${title}"${out ? ' disabled' : ''}>${d}<small>${total || '&nbsp;'}</small></button>`);
    }
    $('ab-calendar').innerHTML = `<div class="vt-month">
        <div class="vt-nav">
            <button type="button" class="vt-nav-btn" data-step="-1" aria-label="Vorheriger Monat"${month <= data.window.from.slice(0, 7) ? ' disabled' : ''}>‹</button>
            <div class="vt-month-title">${MONTHS[m - 1]} ${year}</div>
            <button type="button" class="vt-nav-btn" data-step="1" aria-label="Nächster Monat"${month >= data.window.to.slice(0, 7) ? ' disabled' : ''}>›</button>
        </div>
        <div class="vt-grid ab-grid">${cells.join('')}</div>
    </div>`;
}

// Soll durchgestrichen, darunter der Stand an diesem Tag
function cell(train, field) {
    const before = train.soll?.[field] || '–';
    const after = train.actual?.[field] || '–';
    if (!train.actual || before === after) return `<td class="vt-time">${esc(train.actual ? after : before)}</td>`;
    return `<td class="vt-time vt-time-changed"><del class="vt-time-old">${esc(before)}</del><strong class="vt-time-new">${esc(after)}</strong></td>`;
}

function renderList() {
    const date = state.date.split('-').reverse().join('.');
    const present = Object.keys(KINDS).filter((k) => state.trains.some((t) => t.kinds.includes(k)));
    if (!present.length) {
        $('ab-list').innerHTML = note(`Keine Abweichungen am ${date}.`);
        return;
    }
    const filter = present.map((k) => `<button type="button" data-kind="${k}" aria-pressed="${!state.hidden.has(k)}"><span class="vt-swatch vt-dev-${k}"></span>${KINDS[k]} (${state.trains.filter((t) => t.kinds.includes(k)).length})</button>`).join('');
    const rows = state.trains.filter((t) => t.kinds.some((k) => !state.hidden.has(k))).map((t) => {
        const href = `../trip/?sjyid=${encodeURIComponent(t.sjyid)}&date=${state.date}`;
        // Fährt der Zug nicht, gibt es an diesem Tag keine Fahrt zum Öffnen
        const name = t.actual || t.kinds.includes('stops') ? `<a href="${esc(href)}">${esc(t.number)}</a>` : esc(t.number);
        return `<tr class="ab-train"><td><strong>${name}</strong><div class="vt-kind">${t.kinds.map((k) => KINDS[k]).join(', ')}</div></td>
            <td class="vt-stop">${esc(t.destination)}</td>${cell(t, 'arrival')}${cell(t, 'departure')}${cell(t, 'track')}</tr>`;
    }).join('');
    $('ab-list').innerHTML = `<div class="ab-filter">${filter}</div>
        <table class="vt-table"><thead><tr><th>Zug</th><th>Nach</th><th>An</th><th>Ab</th><th>Gl.</th></tr></thead><tbody>${rows}</tbody></table>`;
}

async function showDay() {
    const { station, date } = state;
    history.replaceState(null, '', `?${new URLSearchParams({ station, date })}`);
    $('ab-list').innerHTML = note('Lade Abweichungen…');
    const data = await load({ station, date });
    if (date !== state.date || station !== state.station) return;
    state.trains = data.trains;
    renderList();
}

const fail = (error) => {
    $('ab-calendar').innerHTML = '';
    $('ab-list').innerHTML = note(error.message);
};

function show() {
    state.month = state.date.slice(0, 7);
    showMonth().catch(fail);
    showDay().catch(fail);
}

// Eigene Vorschlagsliste, DiDok-Kürzel zuerst
let timer;
let search = 0; // verwirft Antworten zu älteren Eingaben

function closeDropdown() {
    clearTimeout(timer);
    search++;
    $('ab-dropdown').hidden = true;
}

async function suggest(q) {
    const id = ++search;
    await initDidokSources();
    const query = new URLSearchParams({ q });
    for (const name of resolveAbbreviations(q)) query.append('exact[]', name);
    const { matches, names } = await load(query);
    if (id !== search) return null;
    const item = (name, code = '') => `<li data-name="${esc(name)}"><span>${esc(name)}</span><span class="ab-code">${esc(code)}</span></li>`;
    $('ab-dropdown').innerHTML = matches.map((n) => item(n, q.toUpperCase())).join('') + names.map((n) => item(n)).join('');
    $('ab-dropdown').hidden = !matches.length && !names.length;
    return [...matches, ...names];
}

function choose(name) {
    closeDropdown();
    state.station = name;
    state.date = $('ab-date').value || today;
    $('ab-station').value = name;
    $('ab-station').blur();
    show();
}

// Enter oder GO: getippter Text wird zum ersten Vorschlag
$('ab-form').addEventListener('submit', async (event) => {
    event.preventDefault();
    const value = $('ab-station').value.trim();
    if (!value) return;
    if (value === state.station) return choose(value);
    clearTimeout(timer);
    try {
        const found = await suggest(value);
        if (found) choose(found.find((n) => n.toLowerCase() === value.toLowerCase()) || found[0] || value);
    } catch (error) { fail(error); }
});

$('ab-station').addEventListener('input', (event) => {
    closeDropdown();
    const q = event.target.value.trim();
    if (q.length < 2) return;
    timer = setTimeout(() => suggest(q).catch(fail), 250);
});

$('ab-dropdown').addEventListener('click', (event) => {
    const item = event.target.closest('li');
    if (item) choose(item.dataset.name);
});

document.addEventListener('click', (event) => {
    if (!event.target.closest('.ab-search, .ab-form button')) closeDropdown();
});

initDidokSources();

$('ab-calendar').addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    if (button.dataset.step) {
        const [y, m] = state.month.split('-').map(Number);
        const target = new Date(Date.UTC(y, m - 1 + Number(button.dataset.step), 1));
        state.month = target.toISOString().slice(0, 7);
        showMonth().catch(fail);
        return;
    }
    state.date = button.dataset.date;
    $('ab-date').value = state.date;
    $('ab-calendar').querySelector('.vt-marked')?.classList.remove('vt-marked');
    button.classList.add('vt-marked');
    showDay().catch(fail);
});

$('ab-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-kind]');
    if (!button) return;
    const kind = button.dataset.kind;
    if (!state.hidden.delete(kind)) state.hidden.add(kind);
    renderList();
});

$('ab-station').value = state.station;
$('ab-date').value = state.date;
if (state.station) show();
