// Verkehrstage einer Fahrt aus dem GTFS-Import (GTFS/verkehrstage.php) als Monatskalender.
// Die Trip-API von opentransportdata liefert die Verkehrstage nicht zuverlässig, GTFS schon.

const ENDPOINT = new URL('../GTFS/verkehrstage.php', import.meta.url).href;
const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const WEEKDAYS = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

const pad = (n) => String(n).padStart(2, '0');
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
})[char]);

function stopReferenceMarkup(stop) {
    const ref = String(stop ?? '');
    const escapedRef = escapeHtml(ref);
    return `<span class="vt-stop-reference" data-stop-ref="${escapedRef}">${escapedRef}</span>`;
}

function stopNameKey(ref) {
    return String(ref || '').match(/^(ch:1:sloid:\d+)(?::|_gen|$)/)?.[1] || String(ref || '');
}

function resolveStopNames(container, tripStops, serverNames = {}) {
    // Namen aus der Datenbank (stops.txt), die Halte der geöffneten Fahrt haben Vorrang
    const names = new Map(Object.entries(serverNames || {}).map(([ref, name]) => [stopNameKey(ref), name]));
    for (const stop of Array.isArray(tripStops) ? tripStops : []) {
        const ref = String(stop?.stopPointRef || '').trim();
        const name = String(stop?.name || stop?.stopName || '').trim();
        if (ref && name) names.set(stopNameKey(ref), name);
    }
    for (const element of container.querySelectorAll('.vt-stop-reference')) {
        const ref = element.dataset.stopRef;
        const name = names.get(stopNameKey(ref));
        if (name) {
            element.textContent = name;
            element.title = ref;
        }
    }
}

// Fahrt per SJYID abfragen. Mehrere Kandidaten möglich, der erste mit Treffern gewinnt.
export async function fetchVerkehrstage(sjyids, { url = ENDPOINT } = {}) {
    const candidates = [...new Set((Array.isArray(sjyids) ? sjyids : [sjyids]).map((s) => String(s || '').trim()).filter(Boolean))];
    let last = null;
    for (const id of candidates) {
        const response = await fetch(`${url}?sjyid=${encodeURIComponent(id)}`);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json();
        if (data.error) throw new Error(data.error);
        last = data;
        if (data.dates?.length) return data;
    }
    return last;
}

const KIND_LABELS = {
    stops: 'Andere Halte als Soll',
    times: 'Andere Zeiten als Soll',
    tracks: 'Anderes Gleis als Soll (nur Info)',
    variant: 'Andere Variante als Soll (Unterschied nicht bekannt)',
};

// Tripansicht und Formationssuche liegen beide eine Ebene unter dem Wurzelverzeichnis.
function variantHref(sjyid, date) {
    return `../trip/?sjyid=${encodeURIComponent(sjyid)}&date=${encodeURIComponent(date)}`;
}

function monthGrid(year, month, info, from, to, marked, today) {
    const first = new Date(Date.UTC(year, month - 1, 1));
    const offset = (first.getUTCDay() + 6) % 7; // Montag = 0
    const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
    const cells = WEEKDAYS.map((d) => `<span class="vt-head">${d}</span>`);
    for (let i = 0; i < offset; i++) cells.push('<span class="vt-empty"></span>');
    for (let d = 1; d <= days; d++) {
        const date = iso(year, month, d);
        const day = info.get(date);
        const cls = ['vt-day'];
        let title = `${d}.${month}.${year}`;
        if (day) {
            cls.push('vt-on');
            if (day.kind !== 'soll') {
                cls.push(`vt-dev-${day.kind}`);
                title += `: ${KIND_LABELS[day.kind] || 'Abweichung'}`;
            }
            if (day.own) cls.push('vt-own');
        } else if (date < from || date > to) cls.push('vt-out');
        if (date === marked) cls.push('vt-marked');
        if (date === today) cls.push('vt-today');
        if (day && day.sjyid) {
            cells.push(`<a class="${cls.join(' ')}" href="${variantHref(day.sjyid, date)}" title="${title}">${d}</a>`);
        } else {
            cells.push(`<span class="${cls.join(' ')}" title="${title}">${d}</span>`);
        }
    }
    return `<div class="vt-grid">${cells.join('')}</div>`;
}

// Tage aus der Antwort: bevorzugt days (alle Varianten der Zugnummer), sonst nur dates (ältere Antwort)
function collectDays(data) {
    const own = new Set(data.dates || []);
    const info = new Map();
    if (Array.isArray(data.days) && data.days.length) {
        for (const d of data.days) info.set(d.date, { kind: d.kind || 'soll', sjyid: d.sjyid, own: own.has(d.date), details: d.details || null, soll: d.soll || '' });
    } else {
        for (const date of own) info.set(date, { kind: 'soll', sjyid: data.sjyid, own: true, details: null });
    }
    return info;
}

function displayTime(value) {
    const time = String(value ?? '');
    const match = time.match(/^(\d+:\d{2})(?::\d{2})?$/);
    return match ? match[1] : time || '–';
}

// Kundentext des Gleises zeigen (12D-F statt intern 6:32). Ohne Kundentext nur das Gleis ohne Perron ("5:9" wird "9").
// Antippen zeigt den internen Wert (Perron:Gleis) kurz an.
const TRACK_REVEAL_MS = 4000;
function trackMarkup(value, label = '', className = '') {
    if (!value) return '–';
    const full = escapeHtml(value);
    const fallback = value.includes(':') ? value.split(':').slice(1).join(':') : value;
    const short = escapeHtml(label || fallback);
    return `<span class="vt-track ${className}" data-short="${short}" data-full="${full}">${short}</span>`;
}

function revealTrack(element) {
    if (element.dataset.full === element.dataset.short) return;
    element.textContent = element.dataset.full;
    element.classList.add('vt-track-revealed');
    clearTimeout(element._vtTimer);
    element._vtTimer = setTimeout(() => {
        element.textContent = element.dataset.short;
        element.classList.remove('vt-track-revealed');
    }, TRACK_REVEAL_MS);
}

const toMinutes = (value) => {
    const match = String(value ?? '').match(/^(\d+):(\d{2})/);
    return match ? Number(match[1]) * 60 + Number(match[2]) : null;
};

// Eine Zeitzelle: unverändert nur die Zeit, bei Änderung altes durchgestrichen und neues.
// Ist die neue Zeit früher, steht sie oben, ist sie später, steht sie unten.
function timeCell(from, to) {
    const before = displayTime(from);
    const after = displayTime(to);
    if (before === after) return `<td class="vt-time">${escapeHtml(before)}</td>`;
    const oldHtml = `<del class="vt-time-old">${escapeHtml(before)}</del>`;
    const newHtml = `<strong class="vt-time-new">${escapeHtml(after)}</strong>`;
    const earlier = toMinutes(to) !== null && toMinutes(from) !== null && toMinutes(to) < toMinutes(from);
    return `<td class="vt-time vt-time-changed">${earlier ? newHtml + oldHtml : oldHtml + newHtml}</td>`;
}

function tableRows(details) {
    const rows = [];
    const row = (kind, stop, cells) => rows.push(`<tr><td class="vt-kind">${kind}</td><td class="vt-stop">${stopReferenceMarkup(stop)}</td>${cells}</tr>`);
    const wide = (html) => `<td class="vt-wide" colspan="2">${html}</td>`;
    for (const stop of details.stops?.removed || []) row('Hält nicht in', stop, wide('–'));
    for (const stop of details.stops?.added || []) row('Hält ausserordentlich in', stop, wide('–'));
    for (const change of details.stops?.flags || []) {
        row('Ein-/Ausstieg', change.stop, wide(`${escapeHtml(change.from || '–')} → ${escapeHtml(change.to || '–')}`));
    }
    for (const change of details.times || []) {
        if (displayTime(change.from_arrival) === displayTime(change.to_arrival)
            && displayTime(change.from_departure) === displayTime(change.to_departure)) continue;
        row('Zeit', change.stop, timeCell(change.from_arrival, change.to_arrival) + timeCell(change.from_departure, change.to_departure));
    }
    for (const change of details.tracks || []) {
        const from = change.from || '';
        const to = change.to || '';
        const fromPlatform = from.split(':', 1)[0];
        const toPlatform = to.split(':', 1)[0];
        const valueClass = from.includes(':') && to.includes(':') && fromPlatform && toPlatform
            ? (fromPlatform === toPlatform ? 'vt-track-same-platform' : 'vt-track-platform-changed')
            : '';
        row('Gleisänderung', change.stop, wide(`${trackMarkup(from, change.from_label)} → ${trackMarkup(to, change.to_label, valueClass)}`));
    }
    return rows;
}

function renderDifference(day, date, soll) {
    if (!day || day.kind === 'soll') return '';
    const title = `<h3>Abweichungen am ${escapeHtml(date.split('-').reverse().join('.'))} (${escapeHtml(day.sjyid)})</h3>`;
    if (!day.details) {
        return `<section class="vt-difference">${title}<p>Detaildaten fehlen, bitte den GTFS-Import mit Detaildaten ausführen.</p></section>`;
    }
    const rows = tableRows(day.details);
    if (!rows.length) return `<section class="vt-difference">${title}<p>Keine Einzeldifferenzen verfügbar.</p></section>`;
    return `<section class="vt-difference">${title}
        <p>Verglichen mit der Soll-Signatur von ${escapeHtml(soll || 'unbekannter SJYID')}:</p>
        <table class="vt-table">
            <thead><tr><th>Art</th><th>Betriebsstelle</th><th>Ankunft</th><th>Abfahrt</th></tr></thead>
            <tbody>${rows.join('')}</tbody>
        </table>
    </section>`;
}

const monthIndex = (year, month) => year * 12 + (month - 1);
const parseMonth = (date) => {
    const [year, month] = String(date).split('-').map(Number);
    return { year, month };
};
const germanDate = (date) => String(date).split('-').reverse().join('.');

// Ein Monat auf einmal, Wechsel per Pfeil. Start im Monat des gewählten Tags.
function buildState(data, { markedDate, today }) {
    const info = collectDays(data);
    if (!info.size) return null;
    const dates = [...info.keys()].sort();
    const from = data.window?.from || dates[0];
    const to = data.window?.to || dates[dates.length - 1];
    const inWindow = (date) => date && date >= from && date <= to;
    const start = inWindow(markedDate) ? markedDate : inWindow(today) ? today : from;
    return { data, info, from, to, markedDate, today, view: parseMonth(start) };
}

function renderCalendar(state) {
    const { info, from, to, markedDate, today, view } = state;
    const current = monthIndex(view.year, view.month);
    const atStart = current <= monthIndex(...Object.values(parseMonth(from)));
    const atEnd = current >= monthIndex(...Object.values(parseMonth(to)));
    const counts = {};
    for (const d of info.values()) if (d.kind !== 'soll') counts[d.kind] = (counts[d.kind] || 0) + 1;
    const deviating = Object.values(counts).reduce((a, b) => a + b, 0);
    const legend = ['stops', 'times', 'tracks', 'variant']
        .filter((k) => counts[k])
        .map((k) => `<span class="vt-legend-item"><span class="vt-swatch vt-dev-${k}"></span>${KIND_LABELS[k]} (${counts[k]})</span>`)
        .join('');
    const hasVariants = deviating > 0;
    const ownHint = hasVariants ? '<span class="vt-legend-item"><span class="vt-swatch vt-on vt-own"></span>Tage dieser Fahrt</span>' : '';
    const summary = `${info.size} Verkehrstage laut GTFS-Fahrplan, ${germanDate(from)} bis ${germanDate(to)}.`
        + (hasVariants ? ` ${deviating} davon weichen vom Soll ab.` : ' Alle Tage identisch.');
    return `<div class="vt-month">
            <div class="vt-nav">
                <button type="button" class="vt-nav-btn" data-vt-step="-1" aria-label="Vorheriger Monat"${atStart ? ' disabled' : ''}>‹</button>
                <div class="vt-month-title">${MONTHS[view.month - 1]} ${view.year}</div>
                <button type="button" class="vt-nav-btn" data-vt-step="1" aria-label="Nächster Monat"${atEnd ? ' disabled' : ''}>›</button>
            </div>
            ${monthGrid(view.year, view.month, info, from, to, markedDate, today)}
        </div>
        ${legend || ownHint ? `<div class="vt-legend">${legend}${ownHint}</div>` : ''}
        <div class="vt-note">${summary}</div>
        <div class="vt-note">Betriebstage anklicken, um die Fahrt an diesem Datum zu öffnen.</div>`;
}

function stepMonth(state, step) {
    const { year, month } = state.view;
    const target = monthIndex(year, month) + step;
    const min = monthIndex(...Object.values(parseMonth(state.from)));
    const max = monthIndex(...Object.values(parseMonth(state.to)));
    if (target < min || target > max) return;
    state.view = { year: Math.floor(target / 12), month: (target % 12) + 1 };
}

function renderDisclosure(content) {
    return `<details class="vt-disclosure">
        <summary class="vt-title">Verkehrstage</summary>
        <div class="vt-disclosure-content">${content}</div>
    </details>`;
}

// Abweichung am gewählten Tag steht direkt sichtbar über dem Aufklappbereich, der nur den Kalender enthält.
function setContent(container, { difference = '', calendar }) {
    const wasOpen = container.querySelector('.vt-disclosure')?.open || false;
    container.innerHTML = `${difference}${renderDisclosure(`<div class="vt-calendar">${calendar}</div>`)}`;
    if (wasOpen) container.querySelector('.vt-disclosure').open = true;
}

function bindNavigation(container) {
    if (container.dataset.vtBound) return;
    container.dataset.vtBound = '1';
    container.addEventListener('click', (event) => {
        const track = event.target.closest('.vt-track');
        if (track) { revealTrack(track); return; }
        const button = event.target.closest('.vt-nav-btn');
        const state = container._vtState;
        if (!button || !state || button.disabled) return;
        stepMonth(state, Number(button.dataset.vtStep));
        container.querySelector('.vt-calendar').innerHTML = renderCalendar(state);
    });
}

// Befüllt einen Container. Fehler zeigen nur einen Hinweis, die Tripansicht bleibt davon unberührt.
export async function showVerkehrstage(container, sjyids, { markedDate = '', tripStops = [] } = {}) {
    if (!container) return;
    bindNavigation(container);
    container._vtState = null;
    setContent(container, { calendar: '<div class="vt-note">Lade Verkehrstage…</div>' });
    try {
        const data = await fetchVerkehrstage(sjyids);
        const now = new Date();
        const today = iso(now.getFullYear(), now.getMonth() + 1, now.getDate());
        const state = buildState(data, { markedDate, today });
        if (!state) {
            setContent(container, { calendar: '<div class="vt-note">Keine Verkehrstage im GTFS-Fahrplan gefunden. Die Fahrt fährt im Importfenster nicht oder ist dort nicht enthalten.</div>' });
            return;
        }
        container._vtState = state;
        setContent(container, {
            difference: renderDifference(state.info.get(markedDate), markedDate, state.info.get(markedDate)?.soll || data.soll),
            calendar: renderCalendar(state),
        });
        resolveStopNames(container, tripStops, data.names);
    } catch (error) {
        setContent(container, { calendar: '<div class="vt-note">Verkehrstage sind gerade nicht verfügbar.</div>' });
        console.warn('Verkehrstage:', error);
    }
}
