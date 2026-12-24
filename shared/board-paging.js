// Früher/Später für Abfahrts- und Ankunftstafel.
//
// Idee: Die Tafel ist ein Zeitfenster. Später setzt genau am Ende des geladenen
// Fensters fort, Früher holt das Fenster direkt davor, beides ohne Lücke.
// Grundlage ist das, was geladen wurde (pro Station eine Ergebnisliste), nicht
// das, was nach Filtern noch sichtbar ist.
//
// Zeiten sind hier immer die Fahrplanzeit (timetabledIso), unabhängig vom
// Countdown-Modus, weil die OJP-Abfrage ebenfalls nach Fahrplanzeit startet.

import { parseCountdownTime } from './countdown.js';

const MIN_SPAN_MIN = 20;      // kleinster Sprung bei Früher (erster Versuch)
const MAX_SPAN_MIN = 180;     // grösster Sprung bei Früher
const RETRY_MIN_SPAN_MIN = 5; // kleinster Sprung bei den Wiederholungen
const MAX_RETRIES = 3;        // zusätzliche Abfragen, bis das Fenster lückenlos anschliesst

export function pagingTime(dep) {
    const date = parseCountdownTime(dep.timetabledIso || dep.estimatedIso);
    return date ? date.getTime() : null;
}

function listTimes(list) {
    return list.map(pagingTime).filter(t => t !== null);
}

/** Früheste geladene Zeit über alle Stationen (ms) oder null. */
export function windowFirst(results) {
    const all = results.flatMap(listTimes);
    return all.length ? Math.min(...all) : null;
}

/**
 * Bis wohin ist das Fenster über alle Stationen vollständig? Jede Station
 * liefert nur ihre nächsten N Abfahrten, die ruhigste Station reicht also am
 * weitesten. Vollständig ist das Fenster nur bis zur Station, die am frühesten
 * aufhört. Leere Listen zählen nicht.
 */
export function windowReach(results) {
    const lasts = results.map(listTimes).filter(t => t.length).map(t => Math.max(...t));
    return lasts.length ? Math.min(...lasts) : null;
}

const floorMinute = ms => Math.floor(ms / 60000) * 60000;

/**
 * Startzeit für Später: die letzte vollständig geladene Minute. Die Fahrten
 * dieser Minute erscheinen oben nochmals, damit keine verloren geht, wenn die
 * Abfrage mitten in einer Minute abgebrochen hat.
 */
export function nextWindowStart(results) {
    const first = windowFirst(results);
    const reach = windowReach(results);
    if (first === null || reach === null) return null;
    let start = floorMinute(reach);
    if (start <= floorMinute(first)) start = floorMinute(first) + 60000; // immer vorwärts
    return new Date(start);
}

function earlierSpanMinutes(results) {
    const first = windowFirst(results);
    const reach = windowReach(results);
    if (first === null || reach === null) return MIN_SPAN_MIN;
    const span = Math.round((reach - first) / 60000);
    return Math.min(MAX_SPAN_MIN, Math.max(MIN_SPAN_MIN, span));
}

/**
 * Lädt das Fenster vor dem bisherigen. Die API kann nur ab einer Zeit vorwärts
 * liefern. Reichen die Ergebnisse nicht bis zur bisher ersten Fahrt (dichterer
 * Takt als vorher), wird der Sprung halbiert und neu abgefragt.
 *
 * fetchWindow(startDate) muss die Ergebnisse pro Station als Array von Arrays
 * liefern. Rückgabe: { start: Date, results }.
 */
export async function loadEarlierWindow({ oldResults, fetchWindow }) {
    const target = windowFirst(oldResults);
    let span = earlierSpanMinutes(oldResults);
    for (let attempt = 0; ; attempt++) {
        const start = new Date(target - span * 60000);
        const results = await fetchWindow(start);
        const reach = windowReach(results);
        const gapless = reach === null || reach >= target;
        if (gapless || attempt >= MAX_RETRIES || span <= RETRY_MIN_SPAN_MIN) {
            return { start, results };
        }
        span = Math.max(RETRY_MIN_SPAN_MIN, Math.floor(span / 2));
    }
}

/**
 * Nach Früher: die bisher oberste Fahrt wieder an den oberen Rand holen, damit
 * die neuen Zeilen "oberhalb" liegen und die Ansicht nicht wegspringt.
 * Gibt false zurück, wenn keine passende Zeile da ist.
 */
export function scrollToAnchor(anchorMs) {
    if (anchorMs === null || anchorMs === undefined) return false;
    const row = [...document.querySelectorAll('.dep-row:not(.filtered-dest)')].find(r => {
        const cell = r.querySelector('.col-time');
        const date = parseCountdownTime(cell?.dataset.tt || cell?.dataset.est);
        return date && date.getTime() >= anchorMs;
    });
    if (!row) return false;
    let offset = document.getElementById('app-header')?.getBoundingClientRect().height ?? 0;
    const fav = document.getElementById('fav-bar');
    if (fav && fav.offsetParent !== null) offset += fav.getBoundingClientRect().height;
    window.scrollTo({ top: row.getBoundingClientRect().top + window.scrollY - offset - 6, behavior: 'auto' });
    return true;
}
