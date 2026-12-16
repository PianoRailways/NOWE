import { withCountdownParam } from '../shared/countdown.js';
import { initHeaderHeight, blockZoom } from '../shared/header.js';
import { initDidokSources, resolveAbbreviations } from '../script/didok-sources.js';

// Die Formation-API liefert i.d.R. nur Daten für heute, manchmal für gestern oder morgen.
const FORMATION_DATE_RANGE_DAYS = 1;
const SEARCH_PAGE_SIZE = 100;
const SEARCH_MAX_PAGES = 3;

// Mapping der TOCodes auf die entsprechenden EVU-Kürzel (wie in formation-new)
const TO_CODE_EVU = {
    '33': 'BLSP',
    '11': 'SBBP',
    '82': 'SOB',
    '86': 'ZB',
    '53': 'TPF',
    '72': 'RhB',
    '65': 'THURBO',
    '73': 'TRN',
};

// Auswahl für die Filter. Ohne Auswahl in einer Gruppe gilt "alle".
const EVU_OPTIONS = [
    { code: '33', label: 'BLS' },
    { code: '11', label: 'SBB' },
    { code: '82', label: 'SOB' },
    { code: '53', label: 'TPF' },
    { code: '65', label: 'THURBO' },
    { code: '72', label: 'RhB' },
    { code: '73', label: 'TRN' },
    { code: '86', label: 'ZB' }
];
const CAT_OPTIONS = ['S', 'R', 'RE', 'IR', 'IC', 'EC', 'ICE'];
const DEFAULT_EVU = ['33'];
const DEFAULT_CAT = ['S'];

function toLocalDateString(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function toLocalTimeString(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function getFormationDateRange() {
    const today = new Date();
    const min = new Date(today.getFullYear(), today.getMonth(), today.getDate() - FORMATION_DATE_RANGE_DAYS);
    const max = new Date(today.getFullYear(), today.getMonth(), today.getDate() + FORMATION_DATE_RANGE_DAYS);
    return { min: toLocalDateString(min), max: toLocalDateString(max) };
}

function updateClock() {
    const el = document.getElementById('live-clock');
    if (el) el.textContent = new Date().toLocaleTimeString('de-CH');
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[character]));
}

// ─── Fahrzeug-Eingabe ────────────────────────────────────────────────────────
// 12 Ziffern = volle EVN (94 85 7525 030-3). 6 Ziffern = Typ plus Nummer (525030),
// verglichen wird dann gegen die Stellen 6 bis 11 der EVN.
function parseEvnInput(value) {
    const digits = String(value || '').replace(/\D/g, '');
    if (digits.length === 12) return { digits, short: false, label: `${digits.slice(5, 8)} ${digits.slice(8, 11)}` };
    if (digits.length === 6) return { digits, short: true, label: `${digits.slice(0, 3)} ${digits.slice(3)}` };
    return null;
}

function evnMatches(id, target) {
    return [id?.evn, id?.parentEvn].some((value) => {
        const digits = String(value || '').replace(/\D/g, '');
        if (digits.length !== 12) return false;
        return target.short ? digits.slice(5, 11) === target.digits : digits === target.digits;
    });
}

// ─── Haltsuche ───────────────────────────────────────────────────────────────
// Parent-SLOID ohne Perron, UIC-Zahlen bleiben wie sie sind.
function parentStopRef(ref) {
    return String(ref || '').match(/^(ch:1:sloid:\d+)(?::|$)/)?.[1] || String(ref || '');
}

async function searchPlaces(name) {
    const now = new Date().toISOString();
    const escaped = name.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));
    const response = await fetch('../proxy.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest>
<siri:RequestTimestamp>${now}</siri:RequestTimestamp><siri:RequestorRef>NOWE26</siri:RequestorRef>
<OJPLocationInformationRequest><siri:RequestTimestamp>${now}</siri:RequestTimestamp>
<InitialInput><Name>${escaped}</Name></InitialInput>
<Restrictions><Type>stop</Type><NumberOfResults>5</NumberOfResults></Restrictions>
</OJPLocationInformationRequest></siri:ServiceRequest></OJPRequest></OJP>`
    });
    if (!response.ok) throw new Error(`OJP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), 'text/xml');
    const text = (node, tag) => node?.getElementsByTagNameNS('*', tag)[0]?.textContent?.trim();
    return [...xml.getElementsByTagNameNS('*', 'StopPlace')].map((place) => ({
        ref: parentStopRef(text(place, 'StopPlaceRef')),
        name: text(place.getElementsByTagNameNS('*', 'StopPlaceName')[0], 'Text') || ''
    })).filter((place) => place.ref && place.name);
}

// Halt aus Eingabe bestimmen: UIC-Nummer, DiDok-Kürzel oder Name.
async function resolveStopInput(value) {
    const query = String(value || '').trim();
    if (!query) return null;
    if (/^\d{7}$/.test(query)) return { ref: query, name: query };
    await initDidokSources();
    for (const candidate of [...resolveAbbreviations(query), query]) {
        const places = await searchPlaces(candidate);
        const exact = places.find((place) => place.name.toLowerCase() === candidate.toLowerCase());
        if (exact || places[0]) return exact || places[0];
    }
    return null;
}

// ─── StopEvents ──────────────────────────────────────────────────────────────
async function fetchStopEvents(stopRef, type, start) {
    const now = new Date().toISOString();
    const response = await fetch('../proxy.php', {
        method: 'POST',
        headers: { 'Content-Type': 'application/xml' },
        body: `<?xml version="1.0" encoding="UTF-8"?>
<OJP xmlns="http://www.vdv.de/ojp" xmlns:siri="http://www.siri.org.uk/siri" version="2.0"><OJPRequest><siri:ServiceRequest>
<siri:RequestTimestamp>${now}</siri:RequestTimestamp><siri:RequestorRef>NOWE26</siri:RequestorRef>
<OJPStopEventRequest><siri:RequestTimestamp>${now}</siri:RequestTimestamp>
<Location><PlaceRef><StopPlaceRef>${stopRef}</StopPlaceRef></PlaceRef><DepArrTime>${new Date(start).toISOString()}</DepArrTime></Location>
<Params><NumberOfResults>${SEARCH_PAGE_SIZE}</NumberOfResults><StopEventType>${type}</StopEventType>
<IncludePreviousCalls>false</IncludePreviousCalls><IncludeOnwardCalls>false</IncludeOnwardCalls></Params>
</OJPStopEventRequest></siri:ServiceRequest></OJPRequest></OJP>`
    });
    if (!response.ok) throw new Error(`OJP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), 'text/xml');
    const text = (node, name) => node?.getElementsByTagNameNS('*', name)[0]?.textContent?.trim();
    const tag = type === 'departure' ? 'ServiceDeparture' : 'ServiceArrival';

    return [...xml.getElementsByTagNameNS('*', 'StopEventResult')].map((result) => {
        const thisCall = result.getElementsByTagNameNS('*', 'ThisCall')[0];
        const time = thisCall?.getElementsByTagNameNS('*', tag)[0];
        const service = result.getElementsByTagNameNS('*', 'Service')[0] || result;
        return {
            number: text(result, 'TrainNumber'),
            time: Date.parse(text(time, 'TimetabledTime')),
            rail: text(result, 'PtMode') === 'rail',
            operator: text(result, 'OperatorRef'),
            cat: text(service, 'ShortName') || '',
            line: text(service, 'PublishedServiceName') || '',
            destination: text(service, 'DestinationText') || ''
        };
    });
}

async function scanStop(stopRef, type, from, to) {
    const all = [];
    let start = from;
    for (let page = 0; page < SEARCH_MAX_PAGES; page++) {
        const events = await fetchStopEvents(stopRef, type, start);
        all.push(...events);
        const last = Math.max(...events.map((event) => event.time).filter(Number.isFinite), 0);
        if (events.length < SEARCH_PAGE_SIZE || last >= to) break;
        start = last;
    }
    return all;
}

// OperatorRef kommt als "ojp:33" oder als Kürzel ("blsp", "sbbp"). Beides ergibt den TOC-Code.
const OPERATOR_TEXT_CODES = { blsp: '33', sbbp: '11', sob: '82', zb: '86', tpf: '53', rhb: '72', thurbo: '65', trn: '73' };

function operatorCode(operator) {
    const ref = String(operator || '').toLowerCase().replace(/^ojp:/, '').trim();
    if (/^\d+$/.test(ref)) return ref;
    if (OPERATOR_TEXT_CODES[ref]) return OPERATOR_TEXT_CODES[ref];
    return ref.includes('bls') ? '33' : ref;
}

// Nur EVU, die Formationsdaten liefern, wie bei den Abfahrts- und Ankunftstafeln,
// wo die Zugnummer sonst nicht anklickbar ist. Alle anderen Züge werden nie abgefragt.
function hasFormationSupport(operator) {
    return Boolean(TO_CODE_EVU[operatorCode(operator)]);
}

// Kategorie aus ShortName, sonst aus dem Linientext (S44 → S, IR15 → IR)
function eventCategory(event) {
    return (event.cat || event.line.match(/^[A-Za-z]+(?=\d|$)/)?.[0] || '').toUpperCase();
}

function evuFor(operator) {
    return TO_CODE_EVU[operatorCode(operator)] || '';
}

// ─── Formation: Cache und Rate-Limit ─────────────────────────────────────────
// Die API erlaubt 50 Anfragen pro Minute für den ganzen Schlüssel, mehrere User teilen
// sich das. Darum hat jeder Browser ein eigenes Budget im gleitenden 60-Sekunden-Fenster.
const RATE_LIMIT_PER_MIN = 25;
const RATE_WINDOW_MS = 60000;
const RATE_PAUSE_S = 60;
const MAX_RATE_FAILS = 3;
const CACHE_PREFIX = 'fz-formation:';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const requestStamps = [];

function cacheKey(number, date, evu) {
    return `${CACHE_PREFIX}${number}|${date}|${evu}`;
}

function cacheGet(key) {
    try {
        const entry = JSON.parse(localStorage.getItem(key));
        if (entry && Date.now() - entry.t < CACHE_TTL_MS && Array.isArray(entry.evns)) return entry.evns;
    } catch { /* kaputter Eintrag */ }
    return null;
}

// Gespeichert werden nur die EVN, nicht die ganze Formation. Leere Liste = keine Daten.
function cacheSet(key, evns) {
    try {
        localStorage.setItem(key, JSON.stringify({ t: Date.now(), evns }));
    } catch { /* Speicher voll, dann eben ohne Cache */ }
}

function cacheCleanup() {
    try {
        for (const key of Object.keys(localStorage)) {
            if (!key.startsWith(CACHE_PREFIX)) continue;
            let entry = null;
            try { entry = JSON.parse(localStorage.getItem(key)); } catch { /* wird entfernt */ }
            if (!entry || Date.now() - entry.t >= CACHE_TTL_MS) localStorage.removeItem(key);
        }
    } catch { /* ignorieren */ }
}

function sleep(ms, run) {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        run.wake = () => { clearTimeout(timer); resolve(); };
    });
}

async function waitForSlot(run) {
    while (!run.cancelled) {
        const now = Date.now();
        while (requestStamps.length && now - requestStamps[0] >= RATE_WINDOW_MS) requestStamps.shift();
        if (requestStamps.length < RATE_LIMIT_PER_MIN) {
            requestStamps.push(now);
            return;
        }
        await sleep(requestStamps[0] + RATE_WINDOW_MS - now + 50, run);
    }
}

// Liefert die EVN aller Fahrzeuge des Zugs (Ziffern). Aus dem Cache ohne Anfrage.
async function loadEvns(candidate, evu, date, run) {
    const key = cacheKey(candidate.number, date, evu);
    const cached = cacheGet(key);
    if (cached) return cached;

    await waitForSlot(run);
    if (run.cancelled) return null;
    const reply = await fetch(`./proxy.php?${new URLSearchParams({ trainNumber: candidate.number, operationDate: date, ...(evu ? { evu } : {}) })}`);
    if (reply.status === 429) throw new Error('Rate Limit');
    if (reply.status === 404) {
        cacheSet(key, []);
        return [];
    }
    const body = await reply.text();
    let data;
    try { data = JSON.parse(body.slice(body.indexOf('{'))); } catch { throw new Error('Antwort ohne JSON'); }
    if (!reply.ok || data.error) {
        if (/limit/i.test(JSON.stringify(data.error || ''))) throw new Error('Rate Limit');
        throw new Error(data.error?.message || `HTTP ${reply.status}`);
    }
    const evns = [];
    for (const formation of data.formations || []) {
        for (const vehicle of formation.formationVehicles || []) {
            const id = vehicle.vehicleIdentifier || {};
            if (id.evn || id.parentEvn) evns.push({ evn: id.evn || '', parentEvn: id.parentEvn || '' });
        }
    }
    cacheSet(key, evns);
    return evns;
}

// ─── Suche ───────────────────────────────────────────────────────────────────
let currentRun = null;

function chipValues(containerId) {
    return [...document.querySelectorAll(`#${containerId} .chip[aria-pressed="true"]`)].map((chip) => chip.dataset.value);
}

function buildChips(containerId, options, selected) {
    const container = document.getElementById(containerId);
    for (const option of options) {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip';
        chip.dataset.value = option.value;
        chip.textContent = option.label;
        chip.setAttribute('aria-pressed', selected.includes(option.value) ? 'true' : 'false');
        chip.addEventListener('click', () => {
            chip.setAttribute('aria-pressed', chip.getAttribute('aria-pressed') === 'true' ? 'false' : 'true');
        });
        container.append(chip);
    }
}

// URL-Wert: "all" = keine Auswahl, fehlend = Standard
function listParam(value, fallback) {
    if (value === null) return fallback;
    return value === 'all' ? [] : value.split(',').filter(Boolean);
}

function setRunning(running) {
    document.getElementById('fetch-button').disabled = running;
    document.getElementById('stop-button').hidden = !running;
}

function formatClock(ms) {
    return new Date(ms).toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
}

function renderResult(state) {
    const { target, matches, checked, total, status } = state;
    const lines = [...new Set(matches.map((m) => m.group))]
        .sort((a, b) => a.localeCompare(b, 'de', { numeric: true }));
    let summary;
    if (lines.length) summary = `Fahrzeug ${escapeHtml(target.label)} im Fenster auf: ${lines.map(escapeHtml).join(', ')}`;
    else if (state.finished) summary = `Fahrzeug ${escapeHtml(target.label)} im Fenster nicht gefunden`;
    else summary = `Suche nach Fahrzeug ${escapeHtml(target.label)}`;

    const groups = lines.map((group) => {
        const hits = matches.filter((m) => m.group === group).sort((a, b) => a.time - b.time).map((m) => {
            const href = withCountdownParam(`../formation-new/?${new URLSearchParams({ train: m.number, ...(m.evu ? { evu: m.evu } : {}), date: state.date })}`);
            return `<div class="fz-hit"><span class="fz-hit-time">${formatClock(m.time)}</span><a href="${escapeHtml(href)}">${escapeHtml(m.number)}</a><span class="fz-hit-dest">${escapeHtml(m.destination)}</span></div>`;
        }).join('');
        return `<div class="fz-group"><div class="fz-group-title">${escapeHtml(group)}</div>${hits}</div>`;
    }).join('');

    document.getElementById('result').innerHTML =
        `<p class="fz-summary">${summary}</p><p class="fz-progress">${escapeHtml(status || `${checked} von ${total} Zügen geprüft`)}</p>${groups}`;
}

function showMessage(kind, text) {
    document.getElementById('result').innerHTML = `<div class="${kind}-message">${escapeHtml(text)}</div>`;
}

async function countdown(seconds, run, label) {
    for (let left = seconds; left > 0 && !run.cancelled; left--) {
        run.onStatus(`${label} weiter in ${left} s`);
        await sleep(1000, run);
    }
}

async function startSearch() {
    if (currentRun) return;
    const target = parseEvnInput(document.getElementById('evn').value);
    const stopInput = document.getElementById('stop').value.trim();
    const date = document.getElementById('date').value;
    // Leere Zeit = jetzt, wie bei den Abfahrtstabellen
    const time = document.getElementById('time').value || toLocalTimeString(new Date());
    const hours = Number(document.getElementById('hours').value) || 3;
    const type = document.getElementById('direction').value;
    const evuSelection = chipValues('evu-chips');
    const catSelection = chipValues('cat-chips');

    if (!target) return showMessage('error', '⚠ Bitte die EVN mit 12 Ziffern (z. B. 94857525030-3) oder 6 Ziffern (z. B. 525030) eingeben.');
    if (!stopInput || !date) return showMessage('error', '⚠ Bitte Bahnhof, Datum und Zeit eingeben.');

    const range = getFormationDateRange();
    if ((date < range.min || date > range.max)
        && !window.confirm('Wirklich abfragen? Die API wird höchstwahrscheinlich keine Antwort haben.')) {
        return showMessage('info', 'Abfrage abgebrochen.');
    }

    // Alle Eingaben stehen in der URL. Datum nur, wenn es nicht heute ist, Zeit nur, wenn gesetzt.
    const url = new URL(window.location.href);
    const setParam = (key, value) => (value ? url.searchParams.set(key, value) : url.searchParams.delete(key));
    setParam('evn', document.getElementById('evn').value.trim());
    setParam('stop', stopInput);
    setParam('date', date === toLocalDateString(new Date()) ? '' : date);
    setParam('time', document.getElementById('time').value);
    setParam('hours', String(hours));
    setParam('dir', type);
    setParam('evu', evuSelection.length ? evuSelection.join(',') : 'all');
    setParam('cat', catSelection.length ? catSelection.join(',') : 'all');
    window.history.replaceState({}, '', url);

    const run = { cancelled: false, wake: null, onStatus: null };
    currentRun = run;
    setRunning(true);
    const state = { target, date, matches: [], checked: 0, total: 0, status: '', finished: false };
    run.onStatus = (status) => { state.status = status; renderResult(state); };

    try {
        showMessage('info', '⏳ Suche Bahnhof...');
        const place = await resolveStopInput(stopInput);
        if (!place) return showMessage('error', `⚠ Bahnhof "${stopInput}" nicht gefunden.`);

        showMessage('info', `⏳ Lade ${type === 'departure' ? 'Abfahrten' : 'Ankünfte'} in ${place.name}...`);
        const from = new Date(`${date}T${time}:00`).getTime();
        const to = from + hours * 3600000;
        const events = await scanStop(place.ref, type, from, to);

        const byNumber = new Map();
        const rejected = [];
        for (const event of events) {
            if (!event.rail || !event.number || !(event.time >= from && event.time <= to)) continue;
            if (!hasFormationSupport(event.operator)) continue;
            if (evuSelection.length && !evuSelection.includes(operatorCode(event.operator))) continue;
            if (catSelection.length && !catSelection.includes(eventCategory(event))) {
                rejected.push({ number: event.number, cat: event.cat, line: event.line, operator: event.operator });
                continue;
            }
            if (!byNumber.has(event.number)) byNumber.set(event.number, event);
        }
        const candidates = [...byNumber.values()].sort((a, b) => a.time - b.time);
        if (!candidates.length) {
            console.warn('Fahrzeugsuche: keine passenden Züge, verworfene Kandidaten (Kategorie passt nicht)', rejected.slice(0, 20));
            return showMessage('info', `Keine passenden Züge in ${place.name} im Fenster ${formatClock(from)} bis ${formatClock(to)}.`);
        }

        state.total = candidates.length;
        const uncached = candidates.filter((c) => !cacheGet(cacheKey(c.number, date, evuFor(c.operator)))).length;
        const minutes = Math.ceil(uncached / RATE_LIMIT_PER_MIN);
        state.status = `${candidates.length} Züge in ${place.name}, davon ${uncached} ohne Zwischenspeicher, Dauer etwa ${minutes} Min.`;
        renderResult(state);

        let rateFails = 0;
        let aborted = false;
        for (const candidate of candidates) {
            if (run.cancelled) break;
            const evu = evuFor(candidate.operator);
            let evns = null;
            while (!run.cancelled) {
                try {
                    evns = await loadEvns(candidate, evu, date, run);
                    rateFails = 0;
                    break;
                } catch (error) {
                    if (error.message === 'Rate Limit') {
                        rateFails++;
                        if (rateFails >= MAX_RATE_FAILS) { aborted = true; break; }
                        await countdown(RATE_PAUSE_S, run, 'Limit erreicht,');
                        continue;
                    }
                    console.warn('Formation fehlgeschlagen', candidate.number, error);
                    break;
                }
            }
            if (aborted || run.cancelled) break;
            state.checked++;
            if (evns && evns.some((id) => evnMatches(id, target))) {
                state.matches.push({ number: candidate.number, evu, time: candidate.time, destination: candidate.destination, group: candidate.line || candidate.cat || '?' });
            }
            state.status = '';
            renderResult(state);
        }

        if (aborted) state.status = `Abgebrochen wegen Rate-Limit, ${state.checked} von ${state.total} Zügen geprüft. Später nochmals starten, geprüfte Züge sind zwischengespeichert.`;
        else if (run.cancelled) state.status = `Gestoppt, ${state.checked} von ${state.total} Zügen geprüft.`;
        else state.finished = true;
        renderResult(state);
    } catch (error) {
        console.warn('Fahrzeugsuche fehlgeschlagen', error);
        showMessage('error', `⚠ Fehler: ${error.message || 'Unbekannt'}`);
    } finally {
        currentRun = null;
        setRunning(false);
    }
}

document.addEventListener('DOMContentLoaded', () => {
    blockZoom();
    initHeaderHeight();
    updateClock();
    setInterval(updateClock, 1000);
    cacheCleanup();
    document.getElementById('btn-home')?.addEventListener('click', () => { window.location = '../'; });
    document.getElementById('live-clock')?.addEventListener('click', () => { window.location = './'; });

    const range = getFormationDateRange();
    const dateInput = document.getElementById('date');
    const now = new Date();
    dateInput.min = range.min;
    dateInput.max = range.max;
    dateInput.value = toLocalDateString(now);

    const params = new URLSearchParams(window.location.search);
    if (params.get('evn')) document.getElementById('evn').value = params.get('evn');
    if (params.get('stop')) document.getElementById('stop').value = params.get('stop');
    if (params.get('date')) dateInput.value = params.get('date');
    if (params.get('time')) document.getElementById('time').value = params.get('time');
    if (params.get('hours')) document.getElementById('hours').value = params.get('hours');
    if (params.get('dir')) document.getElementById('direction').value = params.get('dir');

    buildChips('evu-chips', EVU_OPTIONS.map((o) => ({ value: o.code, label: o.label })), listParam(params.get('evu'), DEFAULT_EVU));
    buildChips('cat-chips', CAT_OPTIONS.map((c) => ({ value: c, label: c })), listParam(params.get('cat'), DEFAULT_CAT));

    document.getElementById('fetch-button').addEventListener('click', startSearch);
    document.getElementById('stop-button').addEventListener('click', () => {
        if (currentRun) { currentRun.cancelled = true; currentRun.wake?.(); }
    });
    for (const id of ['evn', 'stop']) {
        document.getElementById(id).addEventListener('keypress', (event) => {
            if (event.key === 'Enter') { event.preventDefault(); startSearch(); }
        });
    }
    if (params.get('evn') && params.get('stop')) startSearch();
});
