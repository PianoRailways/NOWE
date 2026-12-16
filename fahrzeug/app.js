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
    '86': 'zb',
    '53': 'TPF',
    '72': 'RhB',
    '65': 'THURBO',
    '43': 'CJ',
    '73': 'TRN',
};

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

// BLS: OperatorRef "ojp:33" bzw. Texte mit "bls"
function isBls(operator) {
    const code = String(operator || '').toLowerCase().replace(/^ojp:/, '').trim();
    return code === '33' || code.includes('bls');
}

function isSBahn(event) {
    return event.cat === 'S' || /^S\d+/.test(event.line);
}

function evuFor(operator) {
    const code = String(operator || '').replace(/\D/g, '');
    return TO_CODE_EVU[code] || '';
}
