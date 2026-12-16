import { fetchTripInfo } from '../trip/trip-api-client.js';
import * as sharedStopChain from '../shared/stop-chain.js';
import { renderTripHeader, renderTripMeta } from '../shared/trip-header.js';
import { formatCountdown, isCountdownDefault, withCountdownParam, bindTimeToggle, startCountdownTicker } from '../shared/countdown.js';
import { initHeaderHeight, blockZoom } from '../shared/header.js';
import { showVerkehrstage } from '../shared/verkehrstage.js';
import { initDidokSources, resolveAbbreviations } from '../script/didok-sources.js';
import { FORMATION_EVU_NAMES, evuFromCode, codeFromEvu } from '../shared/formation-operators.js';

let tripRefreshTimer = null;
let markerRefreshTimer = null;
let tripRefreshRunning = false;
let tripListenersBound = false;
let stopNames = {};
window.wagonRegistry = new Map();

// Die Formation-API liefert i.d.R. nur Daten für heute, manchmal für gestern oder morgen.
const FORMATION_DATE_RANGE_DAYS = 1;

function toLocalDateString(date) {
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function getFormationDateRange() {
    const today = new Date();
    const min = new Date(today.getFullYear(), today.getMonth(), today.getDate() - FORMATION_DATE_RANGE_DAYS);
    const max = new Date(today.getFullYear(), today.getMonth(), today.getDate() + FORMATION_DATE_RANGE_DAYS);
    return { min: toLocalDateString(min), max: toLocalDateString(max) };
}

function updateClock() {
    const el = document.getElementById('live-clock');
    if (!el) return;
    const now = new Date();
    el.textContent = now.toLocaleTimeString('de-CH');
}

// Parent-EVN per Tipp in die Zwischenablage, damit sie in der Fahrzeugsuche eingefügt werden kann.
async function copyText(element) {
    const value = element.dataset.copy;
    try {
        await navigator.clipboard.writeText(value);
    } catch {
        const area = document.createElement('textarea');
        area.value = value;
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        try { document.execCommand('copy'); } catch { /* nichts zu tun */ }
        area.remove();
    }
    element.textContent = 'Kopiert';
    window.setTimeout(() => { element.textContent = value; }, 1200);
}

function closeModal() {
    document.getElementById('modal-overlay')?.classList.remove('active');
}

function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[character]));
}

window.toggleStop = toggleStop;
window.showDetails = showDetails;

document.addEventListener("DOMContentLoaded", () => {
    blockZoom();
    const dateInput = document.getElementById('date');
    const dateRange = getFormationDateRange();
    dateInput.value = toLocalDateString(new Date());
    dateInput.min = dateRange.min;
    dateInput.max = dateRange.max;
    initHeaderHeight();
    updateClock();
    setInterval(updateClock, 1000);
    document.getElementById('btn-home')?.addEventListener('click', () => { window.location = '../'; });
    document.getElementById('live-clock')?.addEventListener('click', () => { window.location = './?train='; });
    document.getElementById('fetch-button')?.addEventListener('click', fetchFormation);
    document.getElementById('modal-close')?.addEventListener('click', closeModal);
    document.getElementById('modal-overlay')?.addEventListener('click', (event) => {
        if (event.target === event.currentTarget) closeModal();
    });
    document.addEventListener('click', (event) => {
        const card = event.target.closest('#stopChain .wagon-card:not([disabled])');
        if (!card) return;
        event.stopPropagation();
        const vehicle = window.wagonRegistry.get(`${card.dataset.stopIndex}-${card.dataset.wagonIndex}`);
        const stop = window.formationData?.stops[Number(card.dataset.stopIndex)];
        if (vehicle && stop) showDetails(vehicle, stop);
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') closeModal();
    });
    document.addEventListener('click', (event) => {
        const target = event.target.closest('.copy-evn');
        if (target) copyText(target);
    });

    const trainInput = document.getElementById('trainNumber');
    const evuSelect = document.getElementById('evu');
    const urlParams = new URLSearchParams(window.location.search);
    
    const trainParam = urlParams.get('train');
    const evuParam = urlParams.get('evu');
    const sjyidParam = urlParams.get('sjyid');
    const dateParam = urlParams.get('date');

    if (dateParam) document.getElementById('date').value = dateParam;

    // Dropdown mit bekannten EVU, "Andere…" schaltet das Freitextfeld frei
    const evuDropdown = document.getElementById('evu-select');
    // Die Auswahl kommt aus der zentralen Betreiberliste (shared/formation-operators.js)
    if (evuDropdown) {
        const other = evuDropdown.querySelector('option[value="__other"]');
        for (const name of FORMATION_EVU_NAMES) {
            const option = document.createElement('option');
            option.value = name;
            option.textContent = name;
            evuDropdown.insertBefore(option, other);
        }
    }
    const syncEvuInput = () => {
        const other = evuDropdown.value === '__other';
        evuSelect.hidden = !other;
        if (!other) evuSelect.value = evuDropdown.value;
        else evuSelect.focus();
    };
    if (evuDropdown && evuSelect) {
        if (evuParam) {
            const known = [...evuDropdown.options].some((o) => o.value === evuParam);
            evuDropdown.value = known ? evuParam : '__other';
            evuSelect.value = evuParam;
            evuSelect.hidden = known;
        }
        evuDropdown.addEventListener('change', syncEvuInput);
    }

    if (sjyidParam) {
        loadTripOnly(sjyidParam, urlParams.get('date') || document.getElementById('date').value);
    } else if (trainParam && trainInput) {
        trainInput.value = trainParam;
        fetchFormation();
    }

    if (trainInput) {
        trainInput.addEventListener("keypress", function(event) {
            if (event.key === "Enter") {
                event.preventDefault();
                fetchFormation();
            }
        });

    }
});

async function loadTripOnly(sjyid, date) {
    try {
        const trip = await fetchTripInfo(sjyid, date);
        if (!trip?.stops?.length) return;
        const stops = [];
        const rows = trip.stops.map((stop) => ({
            ...stop,
            fIdx: undefined
        }));
        document.getElementById('result').innerHTML = `
            ${renderTripHeader(trip, { links: 'formation' })}
            <div class="stop-chain" id="stopChain"></div>
            ${renderTripMeta(trip)}
            <section class="verkehrstage" id="verkehrstage"></section>`;
        window.formationData = { formations: [], stops, rows, trip, relationships: [] };
        showVerkehrstage(document.getElementById('verkehrstage'), [sjyid, trip.swissJourneyId], {
            markedDate: date || '',
            tripStops: trip.stops
        });
        sharedStopChain.renderStopChain(window.formationData, {
            expandable: false,
            stopLabel: (row) => stopLabel(row.uic, row.name)
        });
        sharedStopChain.startTripRefresh(window.formationData);
    } catch {
        // Ein Trip-Link darf die Formationsseite nicht stoeren.
    }
}

async function fetchFormation() {
    stopTripRefresh();
    const resultDiv = document.getElementById('result');
    const train = document.getElementById('trainNumber').value;
    const date = document.getElementById('date').value;
    const evu = document.getElementById('evu').value;

    if (!train || !date) {
        resultDiv.innerHTML = `<div class="error-message">⚠ Bitte Zugnummer und Datum eingeben.</div>`;
        return;
    }

    const dateRange = getFormationDateRange();
    if (date < dateRange.min || date > dateRange.max) {
        if (!window.confirm('Wirklich abfragen? Die API wird höchstwahrscheinlich keine Antwort haben.')) {
            resultDiv.innerHTML = `<div class="info-message">Abfrage abgebrochen.</div>`;
            return;
        }
    }

    resultDiv.innerHTML = `<div class="info-message">⏳ Lade Formation...</div>`;

    const operators = evu ? [evu] : FORMATION_EVU_NAMES;
    let foundData = null;
    let successfulEvu = '';
    let rateLimitHit = false;
    const errors = [];

    for (const operator of operators) {
        resultDiv.innerHTML = `<div class="info-message">⏳ Suche bei ${operator}...</div>`;

        try {
            const response = await fetch(`./proxy.php?trainNumber=${encodeURIComponent(train)}&operationDate=${encodeURIComponent(date)}&evu=${encodeURIComponent(operator)}`);
            const responseText = await response.text();

            try {
                const jsonStartIndex = responseText.indexOf('{');
                if (jsonStartIndex !== -1) {
                    const cleanJson = responseText.substring(jsonStartIndex);
                    const data = JSON.parse(cleanJson);

                    const errorMessage = typeof data.error === 'string'
                        ? data.error
                        : data.error?.message;
                    if (errorMessage?.includes('Rate Limit')) {
                        rateLimitHit = true;
                        continue;
                    }

                    if (data.error) {
                        errors.push({ operator, message: errorMessage || 'Unbekannter API-Fehler' });
                        continue;
                    }

                    if (data.formations && data.formations.length > 0) {
                        foundData = data;
                        successfulEvu = operator;
                        break;
                    }
                } else {
                    errors.push({ operator, message: `HTTP ${response.status}: ${responseText.slice(0, 150)}` });
                }
            } catch (jsonError) {
                errors.push({ operator, message: `HTTP ${response.status}: ${responseText.slice(0, 150)}` });
                console.warn(`Kein JSON bei ${operator}`);
            }
        } catch (error) {
            errors.push({ operator, message: error.message || 'Netzwerkfehler' });
            console.warn(`Fehler bei ${operator}`);
        }
    }

    if (!foundData) {
        if (rateLimitHit) {
            resultDiv.innerHTML = `<div class="error-message">⚠ API Rate Limit erreicht. Bitte versuchen Sie es in einer Minute erneut.</div>`;
        } else {
            const groupedErrors = [...new Map(errors.map(({ message }) => [message, errors.filter((error) => error.message === message).map((error) => error.operator)])).entries()]
                .map(([message, operatorsForError]) => `<small>${escapeHtml(message)} (${operatorsForError.join(', ')})</small>`).join('<br>');
            resultDiv.innerHTML = `<div class="error-message">❌ Keine Formationsdaten gefunden.${groupedErrors ? `<br>${groupedErrors}` : ''}</div>`;
        }
        return;
    }

    let trip = null;
    const journeyMeta = foundData.journeyMetaInformation || {};
    const swissJourneyId = journeyMeta.sjyid || journeyMeta.SJYID || journeyMeta.swissJourneyId;
    const operationDate = journeyMeta.operationDate || date;
    if (swissJourneyId) {
        try {
            trip = await fetchTripInfo(swissJourneyId, operationDate);
        } catch {
            trip = null;
        }
    }

    const stops = (foundData.formationsAtScheduledStops || []).map((entry, index) => {
        const scheduledStop = entry.scheduledStop || entry;
        const point = scheduledStop.stopPoint || {};
        const hasVehicleFormation = (foundData.formations || []).some((formation) =>
            (formation.formationVehicles || []).some((vehicle) =>
                (vehicle.formationVehicleAtScheduledStops || []).some((scheduled) => {
                    const scheduledPoint = scheduled.scheduledStop?.stopPoint || scheduled.stopPoint || {};
                    return point.uic && Number(scheduledPoint.uic) === Number(point.uic);
                })
            )
        );
        const tripStop = trip?.stops?.find((candidate) => {
            return isSameStop(candidate.stopPointRef, point.uic);
        });
        return {
            name: point.name || null,
            uic: point.uic,
            index,
            arrivalTime: scheduledStop.stopTime?.arrivalTime ?? entry.stopTime?.arrivalTime,
            departureTime: scheduledStop.stopTime?.departureTime ?? entry.stopTime?.departureTime,
            stopType: scheduledStop.stopType,
            stopModifications: scheduledStop.stopModifications,
            hasFormation: Boolean(entry.formationShort?.formationShortString) || hasVehicleFormation,
            track: entry.track || entry.stopTime?.track || scheduledStop.track || scheduledStop.quay
                || point.track || point.quay || tripStop?.quay,
            formationShort: entry.formationShort || {},
            vehicleGoals: entry.formationShort?.vehicleGoals || []
        };
    });
    console.table(stops.map(({ uic, name, stopType, stopModifications, hasFormation }) =>
        ({ uic, name, stopType, stopModifications, hasFormation })));
    try {
        const response = await fetch(new URL('./uic-namen.json', import.meta.url));
        if (!response.ok) throw new Error(`UIC-Namensmapping konnte nicht geladen werden: HTTP ${response.status}`);
        stopNames = await response.json();
    } catch {
        stopNames = {};
    }

    const header = trip
        ? renderTripHeader(trip, { links: 'formation' })
        : `<div class="trip-header"><div class="line-container"><span class="trip-header__num">${escapeHtml(journeyMeta.trainNumber || foundData.trainMetaInformation?.trainNumber || train)}</span></div></div>`;
    const html = `
        ${header}
        <div class="stop-chain" id="stopChain"></div>
        ${renderTripMeta(trip)}
        <div class="related-journeys" aria-label="Verbundene Fahrten">
            <div class="related-journey">
                <span class="related-journey-label">Vorherige Fahrt</span>
                <span class="related-journey-values" id="previousTrainNumber">-</span>
            </div>
            <div class="related-journey">
                <span class="related-journey-label">Nachfolgende Fahrt</span>
                <span class="related-journey-values" id="nextTrainNumber">-</span>
            </div>
        </div>
        <div class="unit-links" id="unitLinks"></div>
        <section class="verkehrstage" id="verkehrstage"></section>
    `;

    resultDiv.innerHTML = html;
    if (swissJourneyId || trip?.swissJourneyId) {
        showVerkehrstage(document.getElementById('verkehrstage'), [swissJourneyId, trip?.swissJourneyId], {
            markedDate: operationDate || '',
            tripStops: trip?.stops
        });
    }

    window.formationData = {
        formations: foundData.formations || [],
        stops: stops,
        trip,
        journeyMeta,
        rows: createMasterRows(trip, stops),
        metaInformation: foundData.metaInformation || {},
        hints: foundData.hints,
        relationships: foundData.relationships || []
    };
    syncFormationUrl(train, successfulEvu, operationDate);

    updateRelatedJourneys(foundData.relationships || []);
    renderUnitLinks(successfulEvu, operationDate, train);

    sharedStopChain.renderStopChain(window.formationData, {
        expandable: true,
        stopLabel: (row) => stopLabel(row.uic, row.name),
        onToggle: toggleStop
    });
    sharedStopChain.startTripRefresh(window.formationData);
}

function syncFormationUrl(train, evu, date) {
    const url = new URL(window.location.href);
    url.searchParams.set('train', train);
    if (evu) url.searchParams.set('evu', evu);
    if (date) url.searchParams.set('date', date);
    url.searchParams.delete('sjyid');
    window.history.replaceState({}, '', url);
}

function operationDateLabel(date) {
    if (!date) return '';
    const current = window.formationData?.journeyMeta?.operationDate;
    if (!current || date === current) return '';
    const parsed = new Date(`${date}T12:00:00`);
    return Number.isNaN(parsed.getTime()) ? '' : ` <small class="journey-date">${parsed.toLocaleDateString('de-CH', { day: '2-digit', month: '2-digit' })}</small>`;
}

function stopTripRefresh() {
    if (tripRefreshTimer) window.clearInterval(tripRefreshTimer);
    tripRefreshTimer = null;
}

function stopMarkerRefresh() {
    if (markerRefreshTimer) window.clearInterval(markerRefreshTimer);
    markerRefreshTimer = null;
}

async function refreshTrip() {
    if (tripRefreshRunning || document.hidden || !window.formationData?.trip) return;
    const meta = window.formationData.trip;
    const journeyId = meta.swissJourneyId || meta.sjyid || meta.journeyId;
    if (!journeyId) return;
    tripRefreshRunning = true;
    try {
        const operationDate = window.formationData.journeyMeta?.operationDate
            || document.getElementById('date').value;
        const updated = await fetchTripInfo(journeyId, operationDate);
        sharedStopChain.updateTripRows(window.formationData, updated);
        if (updated?.isFinal) stopTripRefresh();
    } catch {
        // Live-Daten sind optional.
    } finally {
        tripRefreshRunning = false;
    }
}

function startTripRefresh() {
    stopTripRefresh();
    stopMarkerRefresh();
    if (!window.formationData?.trip) return;
    tripRefreshTimer = window.setInterval(refreshTrip, 15000);
    markerRefreshTimer = window.setInterval(updateVehicleMarker, 10000);
    if (tripListenersBound) return;
    tripListenersBound = true;
    document.addEventListener('visibilitychange', () => {
        if (!document.hidden) {
            refreshTrip();
            updateVehicleMarker();
        }
    });
    window.addEventListener('resize', () => {
        if (!document.hidden) {
            sharedStopChain.updateTripRows(window.formationData, window.formationData?.trip);
            sharedStopChain.updateVehicleMarker(window.formationData);
        }
    });
    window.addEventListener('pagehide', () => {
        stopTripRefresh();
        stopMarkerRefresh();
    });
}

function createMasterRows(trip, stops) {
    if (!trip?.stops?.length) {
        return stops.map((stop, fIdx) => ({
            name: stopLabel(stop.uic, stop.name),
            stopPointRef: String(stop.uic || ''),
            quay: stop.track,
            fIdx,
            arrival: { timetabled: stop.arrivalTime, estimated: null, delaySec: null },
            departure: { timetabled: stop.departureTime, estimated: null, delaySec: null },
            accessibility: null,
            requestStop: false,
            isThisCall: false,
            serviceStop: String(stop.stopType || '').startsWith('-'),
            noFormation: stop.hasFormation === false
        }));
    }
    let formationCursor = 0;
    const tripRows = trip.stops.map((row, tripIndex) => {
        const match = stops.findIndex((stop, index) => {
            if (index < formationCursor) return false;
            const stopName = stopLabel(stop.uic, stop.name);
            return isSameStop(row.stopPointRef, stop.uic)
                || (row.name && stopName && row.name.trim().toLowerCase() === stopName.trim().toLowerCase());
        });
        if (match >= 0) formationCursor = match + 1;
        const matchedStop = match >= 0 ? stops[match] : null;
        return {
            ...row,
            fIdx: match >= 0 ? match : undefined,
            tripIndex,
            noFormation: Boolean(matchedStop?.hasFormation === false && row.cancelled !== true)
        };
    });
    const rows = [...tripRows];
    stops.forEach((stop, fIdx) => {
        if (tripRows.some((row) => row.fIdx === fIdx)) return;
        // Durchfahrten (stopType D) sind keine Halte und fehlen im Trip zu Recht
        if (stop.stopType === 'D') return;
        const serviceRow = {
            name: stopLabel(stop.uic, stop.name),
            stopPointRef: '',
            quay: stop.track,
            fIdx,
            arrival: { timetabled: stop.arrivalTime, estimated: null, delaySec: null },
            departure: { timetabled: stop.departureTime, estimated: null, delaySec: null },
            accessibility: null,
            requestStop: false,
            serviceStop: true,
            noFormation: stop.hasFormation === false
        };
        const nextIndex = rows.findIndex((row) => row.fIdx !== undefined && row.fIdx > fIdx);
        rows.splice(nextIndex >= 0 ? nextIndex : rows.length, 0, serviceRow);
    });
    return rows;
}

function updateRelatedJourneys(relationships) {

    const currentJourneyId = window.formationData?.journeyMeta?.SJYID || window.formationData?.journeyMeta?.sjyid;
    const currentOperationDate = window.formationData?.journeyMeta?.operationDate
        || document.getElementById('date')?.value;
    // Alle Vorgänger/Nachfolger sammeln (bei Doppeltraktion oft mehrere)
    const relatedMetas = (direction) => {
        const found = new Map();
        const add = (info) => {
            const trainMeta = info?.trainMetaInformation;
            const meta = info?.journeyMetaInformation;
            if (!(trainMeta?.trainNumber > 0) || (meta?.SJYID && meta.SJYID === currentJourneyId)) return;
            const operationDate = meta?.operationDate || currentOperationDate;
            const key = `${trainMeta.trainNumber}|${operationDate}`;
            if (!found.has(key)) found.set(key, { ...trainMeta, operationDate });
        };

        relationships
            .filter((relationship) => relationship.vehicleRelationshipDetails?.direction === direction)
            .forEach((relationship) => {
                add(relationship.advancedJourneyInformation1);
                add(relationship.advancedJourneyInformation2);
            });

        // Fallback: Angaben an den einzelnen Fahrzeugen
        if (!found.size) {
            const relation = direction === 'V' ? 'previousVehicleJourney' : 'nextVehicleJourney';
            for (const formation of window.formationData?.formations || []) {
                for (const vehicle of formation.formationVehicles || []) {
                    const info = vehicle.vehicleProperties?.vehicleRelation?.[relation];
                    if (info?.journeyMetaInformation?.SJYID) add(info);
                }
            }
        }
        return [...found.values()];
    };

    const render = (elementId, metas) => {
        const container = document.getElementById(elementId);
        if (!metas.length) {
            container.textContent = '-';
            return;
        }
        container.replaceChildren(...metas.map(({ trainNumber, toCode, operationDate }) => {
            const link = document.createElement('a');
            link.className = 'related-journey-value';
            link.innerHTML = `${trainNumber}${operationDateLabel(operationDate)}`;
            let url = `./?train=${encodeURIComponent(trainNumber)}`;
            if (evuFromCode(toCode)) url += `&evu=${encodeURIComponent(evuFromCode(toCode))}`;
            if (operationDate) url += `&date=${encodeURIComponent(operationDate)}`;
            link.href = withCountdownParam(url);
            return link;
        }));
    };

    render('previousTrainNumber', relatedMetas('V'));
    render('nextTrainNumber', relatedMetas('N'));
}

// Zugteile, die unterwegs dazukommen oder enden. Dafür liefert die API keine
// relationships, darum Suche über die EVN in den Zügen am selben Bahnhof.
// Geht ein Zugteil auf eine Leerfahrt, steht sie in keiner API. Dann wird ringweise
// auf die Nachbarhalte ausgewichen. Dort zählen nur Züge, die genau dort beginnen
// (Folgeleistung) bzw. enden (Vorleistung), weil eine Leerfahrt am Zielort
// ankommt und nicht mitten in einem Kundenzug dazustösst.
const SEARCH_WINDOW_MIN = 240;
const SEARCH_BATCH = 10;
const SEARCH_MAX_RING = 3;
const SEARCH_MAX_NEIGHBOURS = 6;
const SEARCH_PAGE_SIZE = 100;
const SEARCH_MAX_PAGES = 3;

function renderUnitLinks(evu, date, train) {
    const container = document.getElementById('unitLinks');
    const { stops, formations } = window.formationData;
    const units = new Map();
    for (const formation of formations) {
        for (const vehicle of formation.formationVehicles || []) {
            const id = vehicle.vehicleIdentifier || {};
            const key = id.parentEvn || id.evn;
            if (!key || units.has(key)) continue;
            units.set(key, { key, evn: id.evn, ...vehicleRange(vehicle) });
        }
    }

    for (const unit of units.values()) {
        const digits = unit.key.replace(/\D/g, '');
        const name = digits.length === 12 ? `${digits.slice(5, 8)} ${digits.slice(8, 11)}` : unit.key;
        const cases = [];
        if (stopIndexByUic(unit.from?.uic) > 0) cases.push({ direction: 'V', stop: unit.from, text: 'ab' });
        const end = stopIndexByUic(unit.to?.uic);
        if (end >= 0 && end < stops.length - 1) cases.push({ direction: 'N', stop: unit.to, text: 'bis' });

        for (const { direction, stop, text } of cases) {
            const row = document.createElement('div');
            row.className = 'related-journey';
            const label = document.createElement('span');
            label.className = 'related-journey-label';
            label.textContent = `${name} ${text} ${stopLabel(stop.uic, stop.name)}`;

            const controls = document.createElement('div');
            controls.className = 'unit-link-actions';
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'unit-link-button';
            button.textContent = direction === 'V' ? 'Vorleistung suchen' : 'Folgeleistung suchen';
            const manualButton = document.createElement('button');
            manualButton.type = 'button';
            manualButton.className = 'unit-link-button';
            manualButton.textContent = 'in Bahnhof…';
            const form = document.createElement('form');
            form.className = 'unit-link-form';
            form.hidden = true;
            const input = document.createElement('input');
            input.type = 'text';
            input.placeholder = 'Bahnhof oder Kürzel, z. B. BDF';
            input.autocomplete = 'off';
            input.setAttribute('aria-label', direction === 'V' ? 'Vorleistung in Bahnhof suchen' : 'Folgeleistung in Bahnhof suchen');
            const go = document.createElement('button');
            go.type = 'submit';
            go.className = 'unit-link-button';
            go.textContent = 'Suchen';
            form.append(input, go);

            const at = stops[stopIndexByUic(stop.uic)];
            const time = direction === 'N' ? at.arrivalTime : at.departureTime;
            let search = null;
            let viaStop = '';
            const setBusy = (busy) => { button.disabled = manualButton.disabled = go.disabled = busy; };

            async function step() {
                setBusy(true);
                button.textContent = 'Suche…';
                try {
                    const result = await search.next();
                    if (result.status === 'found') {
                        const link = document.createElement('a');
                        link.className = 'related-journey-value';
                        link.textContent = result.number;
                        link.href = withCountdownParam(`./?${new URLSearchParams({ train: result.number, evu: result.evu, date })}`);
                        const note = document.createElement('small');
                        note.className = 'unit-link-note';
                        if (result.ring > 0 || viaStop) {
                            note.textContent = ` ${direction === 'N' ? 'ab' : 'bis'} ${result.stopName || viaStop || 'Nachbarhalt'}, dazwischen Leerfahrt`;
                        }
                        controls.replaceChildren(link, note);
                        form.remove();
                        return;
                    }
                    if (result.status === 'exhausted') {
                        search = null;
                        viaStop = '';
                        button.textContent = 'Nicht gefunden';
                    } else {
                        button.textContent = `Weiter suchen (${result.ring === 0 ? (viaStop || 'Bahnhof') : `${result.ring}. Nachbarhalt`})`;
                    }
                } catch (error) {
                    console.warn('Zugteil-Suche fehlgeschlagen', error);
                    button.textContent = error.message === 'Rate Limit' ? 'Limit erreicht, später weiter' : 'Fehler, nochmals';
                }
                setBusy(false);
            }

            button.addEventListener('click', () => {
                if (!search) {
                    viaStop = '';
                    search = createUnitSearch({ evn: unit.evn, uic: stop.uic, time, direction, evu, date, currentTrain: train });
                }
                step();
            });
            manualButton.addEventListener('click', () => {
                form.hidden = !form.hidden;
                if (!form.hidden) input.focus();
            });
            form.addEventListener('submit', async (event) => {
                event.preventDefault();
                setBusy(true);
                button.textContent = 'Suche Halt…';
                try {
                    const place = await resolveStopInput(input.value);
                    if (!place) {
                        button.textContent = 'Halt nicht gefunden';
                        setBusy(false);
                        return;
                    }
                    viaStop = place.name;
                    search = createUnitSearch({ evn: unit.evn, uic: place.ref, time, direction, evu, date, currentTrain: train });
                    await step();
                } catch (error) {
                    console.warn('Haltsuche fehlgeschlagen', error);
                    button.textContent = 'Fehler, nochmals';
                    setBusy(false);
                }
            });

            controls.append(button, manualButton);
            row.append(label, controls, form);
            container.append(row);
        }
    }
}

// Halt aus Eingabe bestimmen: UIC-Nummer, DiDok-Kürzel oder Name.
async function resolveStopInput(value) {
    const query = String(value || '').trim();
    if (!query) return null;
    if (/^\d{7}$/.test(query)) return { ref: query, name: stopLabel(query) };
    await initDidokSources();
    for (const candidate of [...resolveAbbreviations(query), query]) {
        const places = await searchPlaces(candidate);
        const exact = places.find((place) => place.name.toLowerCase() === candidate.toLowerCase());
        if (exact || places[0]) return exact || places[0];
    }
    return null;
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

// Parent-SLOID ohne Perron, UIC-Zahlen bleiben wie sie sind.
function parentStopRef(ref) {
    return String(ref || '').match(/^(ch:1:sloid:\d+)(?::|$)/)?.[1] || String(ref || '');
}

// Einheitlicher Schlüssel, damit UIC und SLOID desselben Halts als gleich gelten.
function stopKey(ref) {
    const sloid = String(ref).match(/^ch:1:sloid:(\d{1,5})$/);
    return sloid ? `85${sloid[1].padStart(5, '0')}` : String(ref);
}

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
<IncludePreviousCalls>true</IncludePreviousCalls><IncludeOnwardCalls>true</IncludeOnwardCalls></Params>
</OJPStopEventRequest></siri:ServiceRequest></OJPRequest></OJP>`
    });
    if (!response.ok) throw new Error(`OJP ${response.status}`);
    const xml = new DOMParser().parseFromString(await response.text(), 'text/xml');
    const text = (node, name) => node?.getElementsByTagNameNS('*', name)[0]?.textContent?.trim();
    const tag = type === 'departure' ? 'ServiceDeparture' : 'ServiceArrival';
    const callRefs = (result, name) => [...result.getElementsByTagNameNS('*', name)]
        .map((call) => parentStopRef(text(call, 'StopPointRef'))).filter(Boolean);

    return [...xml.getElementsByTagNameNS('*', 'StopEventResult')].map((result) => {
        const thisCall = result.getElementsByTagNameNS('*', 'ThisCall')[0];
        const time = thisCall?.getElementsByTagNameNS('*', tag)[0];
        return {
            number: text(result, 'TrainNumber'),
            time: Date.parse(text(time, 'TimetabledTime')),
            rail: text(result, 'PtMode') === 'rail',
            operator: text(result, 'OperatorRef'),
            stopName: text(thisCall?.getElementsByTagNameNS('*', 'StopPointName')[0], 'Text'),
            previous: callRefs(result, 'PreviousCall'),
            onward: callRefs(result, 'OnwardCall')
        };
    });
}

// Sucht schrittweise den Zug, in dem die EVN als nächstes (N) bzw. zuvor (V) vorkommt.
// next() fragt höchstens SEARCH_BATCH Formationen ab und kann beliebig oft
// aufgerufen werden, damit das API-Kontingent in der Hand des Benutzers bleibt.
function createUnitSearch({ evn, uic, time, direction, evu, date, currentTrain }) {
    const reference = Date.parse(time);
    const forward = direction === 'N';
    const type = forward ? 'departure' : 'arrival';
    const from = forward ? reference : reference - SEARCH_WINDOW_MIN * 60000;
    const to = forward ? reference + SEARCH_WINDOW_MIN * 60000 : reference;
    const scanned = new Set([stopKey(uic)]);
    const checked = new Set([String(currentTrain)]);
    // Ein Zugteil bleibt im selben EVU. Züge anderer EVU werden gar nicht erst abgefragt.
    const expectedCode = codeFromEvu(evu);
    const sameOperator = (event) => {
        const code = String(event.operator || '').replace(/\D/g, '');
        return !expectedCode || !code || code === expectedCode;
    };
    let frontier = [String(uic)];
    let queue = [];
    let ring = -1;

    async function scanStop(stopRef) {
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

    // Lädt den nächsten Ring: Kandidaten aus dem Halt (ring 0) bzw. den Nachbarhalten.
    async function refill() {
        if (ring >= SEARCH_MAX_RING || !frontier.length) return false;
        ring++;
        const neighbours = new Map();
        const candidates = new Map();
        for (const stopRef of frontier) {
            for (const event of await scanStop(stopRef)) {
                const neighbour = forward ? event.onward[0] : event.previous.at(-1);
                if (neighbour && !scanned.has(stopKey(neighbour))) {
                    neighbours.set(neighbour, (neighbours.get(neighbour) || 0) + 1);
                }
                const startsHere = forward ? !event.previous.length : !event.onward.length;
                if (!event.rail || !event.number || checked.has(event.number) || !sameOperator(event)
                    || !(event.time >= from && event.time <= to)
                    || (forward ? event.time < reference : event.time > reference)
                    || (ring > 0 && !startsHere)) continue;
                candidates.set(event.number, { ...event, ring });
            }
        }
        queue = [...candidates.values()].sort((a, b) => forward ? a.time - b.time : b.time - a.time);
        frontier = [...neighbours.entries()].sort((a, b) => b[1] - a[1])
            .slice(0, SEARCH_MAX_NEIGHBOURS).map(([ref]) => ref);
        frontier.forEach((ref) => scanned.add(stopKey(ref)));
        return true;
    }

    async function containsUnit(candidate) {
        const reply = await fetch(`./proxy.php?${new URLSearchParams({ trainNumber: candidate.number, operationDate: date, evu })}`);
        if (reply.status === 429) throw new Error('Rate Limit');
        const body = await reply.text();
        let data;
        try { data = JSON.parse(body.slice(body.indexOf('{'))); } catch { return false; }
        return (data.formations || []).some((formation) =>
            (formation.formationVehicles || []).some((vehicle) => vehicle.vehicleIdentifier?.evn === evn));
    }

    return {
        async next() {
            let used = 0;
            while (used < SEARCH_BATCH) {
                if (!queue.length && !(await refill())) return { status: 'exhausted', ring };
                const candidate = queue.shift();
                if (!candidate) continue;
                checked.add(candidate.number);
                used++;
                if (await containsUnit(candidate)) {
                    return { status: 'found', number: candidate.number, evu, ring: candidate.ring, stopName: candidate.stopName };
                }
            }
            return { status: 'more', ring };
        }
    };
}

const FLIP_DIRECTION = true;
const DIRECTION_ARROW = FLIP_DIRECTION ? '→' : '←';

const UNKNOWN_ATTRIBUTES = new Set();
const KNOWN_WAGON_CODES = new Set(['W', 'W1', 'W2']);
const FORMATION_ATTRIBUTES = new Set(['NF', 'VH', 'VR', 'KW', 'BHP', 'FZ', 'BZ']);
const BIKE_ICON = '<svg class="ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="16" r="3.5"/><circle cx="19" cy="16" r="3.5"/><path d="M5 16 9 9h6l4 7M9 9l2 7 4-7M5 16h6M7.5 7.5h3M14 7h2.5"/></svg>';

function parseFormationShort(value) {
    if (!value) return [];
    const normalized = String(value).replace(/@([A-Z]+)/g, ',@$1,').replace(/,{2,}/g, ',');
    const result = [];
    const stack = [{ items: [] }];
    let pendingUncounted = false;
    let sector = '';
    const addAttributes = (items, value) => {
        String(value || '').replace(/^#/, '').split(';').filter(Boolean).forEach((attr) => {
            if (!FORMATION_ATTRIBUTES.has(attr) && !UNKNOWN_ATTRIBUTES.has(attr)) {
                UNKNOWN_ATTRIBUTES.add(attr);
                console.warn(`Unbekanntes Formationsattribut: ${attr}`);
            }
            items.forEach((item) => item.attrs.add(attr));
        });
    };
    const addToken = (token) => {
        let clean = token.trim();
        if (!clean || clean === 'F') return;
        if (clean.startsWith('@')) {
            sector = clean.slice(1);
            return;
        }
        const counted = !clean.startsWith('-') && !stack.some((group) => group.uncounted);
        clean = clean.replace(/^-/, '');
        const [base, attrPart] = clean.split('#');
        const [kindPart, numberPart] = base.split(':');
        const percentKind = /^%[A-Z0-9]+$/i.test(kindPart);
        const restaurantKind = /^%?W[12]?$/i.test(kindPart);
        const kind = /^(WL|CC)$/i.test(kindPart) ? kindPart.toUpperCase() : '';
        const type = /^LK$/i.test(kindPart) ? 'loco' : 'wagon';
        const classes = /^\d+$/.test(kindPart) ? kindPart.replace(/[^12]/g, '') : '';
        const code = restaurantKind ? kindPart.replace(/^%/, '').toUpperCase() : percentKind ? kindPart.slice(1).toUpperCase() : '';
        const unserved = restaurantKind && kindPart.startsWith('%');
        if (restaurantKind) {
            const item = { type: 'wagon', classes: '', kind: '', label: '', code, unserved, number: numberPart && /^\d+$/.test(numberPart) ? Number(numberPart) : null, attrs: new Set(), sector, counted };
            addAttributes([item], attrPart);
            stack.at(-1).items.push(item);
            return;
        }
        if (!classes && !kind && type === 'wagon' && !percentKind && !/^[A-Z]+$/i.test(kindPart)) return;
        if (percentKind && !KNOWN_WAGON_CODES.has(code) && !UNKNOWN_ATTRIBUTES.has(code)) {
            UNKNOWN_ATTRIBUTES.add(code);
            console.warn(`Unbekannter Formationscode: ${code}`);
        } else if (/^[A-Z]+$/i.test(kindPart) && !['WL', 'CC', 'LK'].includes(kindPart.toUpperCase()) && !UNKNOWN_ATTRIBUTES.has(kindPart)) {
            UNKNOWN_ATTRIBUTES.add(kindPart);
            console.warn(`Unbekannte Wagenart: ${kindPart}`);
        }
        const label = percentKind ? '' : kind || (type === 'loco' ? 'Lok' : (!classes && /^[A-Z]+$/i.test(kindPart) ? kindPart.toUpperCase() : ''));
        const item = { type, classes: classes === '21' ? '12' : classes, kind, label, code, unserved: false, number: numberPart && /^\d+$/.test(numberPart) ? Number(numberPart) : null, attrs: new Set(), sector, counted };
        addAttributes([item], attrPart);
        stack.at(-1).items.push(item);
    };
    const tokens = normalized.match(/@[^,()[\]]+|#[^,()[\]]+|[()[\],]|[^,()[\]]+/g) || [];
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i].trim();
        if (token === '(' || token === '[') {
            stack.push({ items: [], uncounted: token === '(' ? pendingUncounted : false });
            pendingUncounted = false;
        } else if (token === ')' || token === ']') {
            const group = stack.length > 1 ? stack.pop() : stack[0];
            const following = tokens[i + 1]?.trim();
            if (following?.startsWith(':')) {
                const suffix = following.match(/^:(\d+)(?:#(.+))?$/);
                const last = group.items.at(-1);
                if (suffix && last && last.number === null) {
                    last.number = Number(suffix[1]);
                    if (suffix[2]) addAttributes([last], suffix[2]);
                }
                i++;
            } else if (following?.startsWith('#')) {
                addAttributes(group.items, following);
                i++;
            }
            stack.at(-1).items.push(...group.items);
        } else if (token === '-') {
            pendingUncounted = true;
        } else if (token !== ',') {
            if (pendingUncounted) pendingUncounted = false;
            addToken(token);
        }
    }
    result.push(...stack[0].items);
    return result;
}

function stopEntryFor(vehicle, stop) {
    return (vehicle.formationVehicleAtScheduledStops || []).find((entry) =>
        entry.stopPoint?.uic === stop.uic
    );
}

function stopIndexByUic(uic) {
    return window.formationData.stops.findIndex((item) => item.uic === uic);
}

function vehicleCoversStop(vehicle, stopIdx, stop) {
    if (!stopEntryFor(vehicle, stop)) return false;
    const from = stopIndexByUic(vehicle.vehicleProperties?.fromStop?.uic);
    const to = stopIndexByUic(vehicle.vehicleProperties?.toStop?.uic);
    return from === -1 || to === -1 || (from <= stopIdx && stopIdx <= to);
}

// Die API teilt den Lauf in Abschnitte. fromStop/toStop gelten nur je Abschnitt,
// der echte Laufweg eines Fahrzeugs ergibt sich erst über alle Abschnitte.
function vehicleRange(vehicle) {
    const evn = vehicle.vehicleIdentifier?.evn;
    let from = vehicle.vehicleProperties?.fromStop;
    let to = vehicle.vehicleProperties?.toStop;
    if (!evn) return { from, to };
    for (const formation of window.formationData.formations) {
        for (const other of formation.formationVehicles || []) {
            if (other.vehicleIdentifier?.evn !== evn) continue;
            const start = other.vehicleProperties?.fromStop;
            const end = other.vehicleProperties?.toStop;
            if (stopIndexByUic(start?.uic) >= 0 && stopIndexByUic(start.uic) < stopIndexByUic(from?.uic)) from = start;
            if (stopIndexByUic(end?.uic) > stopIndexByUic(to?.uic)) to = end;
        }
    }
    return { from, to };
}

function formationForStop(stopIdx) {
    const stop = window.formationData.stops[stopIdx];
    const parserData = parseFormationShort(stop.formationShort?.formationShortString);
    const candidates = window.formationData.formations.map((formation, index) => ({
        formation, index,
        vehicles: (formation.formationVehicles || []).filter((vehicle) => vehicleCoversStop(vehicle, stopIdx, stop))
    })).filter((candidate) => candidate.vehicles.length);
    if (!candidates.length) return { formation: null, vehicles: [], parserData };

    const hasNumbers = parserData.some((token) => token.number !== null);
    if (hasNumbers) {
        for (let c = candidates.length - 1; c >= 0; c--) {
            const candidate = candidates[c];
            const vehicles = parserData.map((token, index) => token.number !== null
                ? candidate.vehicles.find((vehicle) => Number(vehicle.number) === token.number) || null
                : candidate.vehicles.find((vehicle) => Number(vehicle.position) === index + 1) || null);
            if (vehicles.some(Boolean)) return { formation: candidate.formation, vehicles, parserData };
        }
    } else {
        const matching = candidates.filter((candidate) => candidate.vehicles.length === parserData.length);
        const candidate = matching.at(-1) || candidates.at(-1);
        const vehicles = [...candidate.vehicles].sort((a, b) => (a.position || 0) - (b.position || 0));
        if (!parserData.length || vehicles.length === parserData.length) {
            return { formation: candidate.formation, vehicles, parserData };
        }
        console.warn('FormationShort und Wagenanzahl stimmen nicht überein.');
        return { formation: candidate.formation, vehicles, parserData: [] };
    }
    return { formation: candidates.at(-1).formation, vehicles: candidates.at(-1).vehicles, parserData: [] };
}

function orderedFormation(vehicles, parserData) {
    const items = vehicles.map((vehicle, index) => ({ vehicle, sourceIndex: index, parsed: parserData[index] }));
    return FLIP_DIRECTION ? items.reverse() : items;
}

function fmtTime(value) {
    if (!value) return null;
    const match = String(value).match(/T(\d{2}):(\d{2})/);
    return match ? `${match[1]}:${match[2]}` : formatTime(value);
}

function delayLabel(seconds) {
    if (!seconds) return '';
    const sign = seconds > 0 ? '+' : '−';
    const absolute = Math.abs(seconds);
    const type = seconds < 0 ? ' delay-badge--early' : '';
    return `<span class="delay-badge${type}">${sign}${Math.floor(absolute / 60)}:${String(absolute % 60).padStart(2, '0')}</span>`;
}

function accessIcon(type) {
    return type ? `<span class="access-icon" title="${type}">♿</span>` : '';
}

function isSameStop(stopPointRef, uic) {
    const ref = String(stopPointRef || '');
    if (!ref || !uic) return false;
    const sloid = ref.match(/^ch:1:sloid:(\d+)/i)?.[1];
    if (sloid) return 8500000 + Number(sloid) === Number(uic);
    return /^\d{7}$/.test(ref) && Number(ref) === Number(uic);
}

function stopLabel(uic, name) {
    const uicText = uic === undefined || uic === null ? '' : String(uic);
    const uicNumber = uicText.match(/\d{7}/)?.[0] || '';
    const mappedName = Object.entries(stopNames).find(([key]) =>
        key === uicText || key === uicNumber || key.replace(/\D/g, '') === uicNumber
    )?.[1] || '';
    if (mappedName) return mappedName;
    if (name && !/^UIC\s+\d+$/i.test(String(name).trim())) return name;
    const tripStop = window.formationData?.trip?.stops?.find((stop) => {
        return isSameStop(stop.stopPointRef, uicNumber);
    });
    return tripStop?.name || mappedName || `UIC ${uic || '-'}`;
}

function timeRow(value, estimated, delay, kind) {
    const target = estimated || value || '';
    const countdownDefault = isCountdownDefault() && target;
    const time = countdownDefault ? formatCountdown(target) : (fmtTime(value) || '--:--');
    const badge = delayLabel(delay);
    const badgeHtml = countdownDefault
        ? badge.replace('class="delay-badge"', 'class="delay-badge" style="display:none"')
        : badge;
    return `<div class="time-row" data-tt="${value || ''}" data-est="${estimated || ''}" data-delay="${delay || 0}">
        <span class="ps-time ps-time--${kind}" data-clock="${fmtTime(value) || '--:--'}"${countdownDefault ? ` data-cd-target="${target}"` : ''}>${time}</span><span class="delay-slot">${badgeHtml}</span>
    </div>`;
}

function renderStopChain() {
    const { stops, rows } = window.formationData;
    const chain = document.getElementById('stopChain');
    let previousDay = null;
    chain.innerHTML = rows.map((row, idx) => {
        const fIdx = row.fIdx;
        const stop = fIdx === undefined ? row : stops[fIdx];
        const isFirst = idx === 0;
        const isLast = idx === rows.length - 1;
        const arrival = row.arrival?.timetabled || stop.arrivalTime;
        const departure = row.departure?.timetabled || stop.departureTime;
        const cancelled = row.cancelled === true;
        const rowTime = arrival || departure;
        const day = rowTime ? rowTime.slice(0, 10) : null;
        let daySeparator = '';
        if (day && day !== previousDay && previousDay !== null) {
            const date = new Date(`${day}T12:00:00`);
            daySeparator = `<div class="day-separator">${date.toLocaleDateString('de-CH', { weekday: 'short', day: '2-digit', month: '2-digit' })}</div>`;
        }
        if (day) previousDay = day;
        const times = isFirst
            ? timeRow(departure, row.departure?.estimated, cancelled ? null : row.departure?.delaySec, 'dep')
            : isLast
                ? timeRow(arrival, row.arrival?.estimated, cancelled ? null : row.arrival?.delaySec, 'arr')
                : `${timeRow(arrival, row.arrival?.estimated, cancelled ? null : row.arrival?.delaySec, 'arr')}${timeRow(departure, row.departure?.estimated, cancelled ? null : row.departure?.delaySec, 'dep')}`;
        const quay = fIdx !== undefined ? stops[fIdx].track : row.quay;
        const quayHtml = sharedStopChain.quayMarkup({ ...row, quay });
        const link = withCountdownParam(`https://nowe.stellwerksim.ch/?stop=${encodeURIComponent(row.stopPointRef || row.name)}&date=${encodeURIComponent(document.getElementById('date').value)}${arrival ? `&time=${encodeURIComponent(formatTime(arrival))}` : ''}`);
        const unplanned = row.unplannedStop === true;
        const service = row.serviceStop === true;
        const stopClasses = [unplanned ? 'stop-unplanned' : '', cancelled ? 'stop-cancelled' : '', service ? 'service-name' : ''].filter(Boolean).join(' ');
        const rowBody = `<span class="chain-stop-text"><a class="${stopClasses}" href="${link}">${stopLabel(stop.uic, row.name)}</a>${cancelled ? '<small class="stop-cancelled">Halt entfällt</small>' : ''}${accessIcon(row.accessibility)}${row.requestStop ? '<span class="request-stop-badge">HaV</span>' : ''}</span><span class="chain-quay">${quayHtml}</span>`;
        const stopClass = [isFirst ? 'formation-stop--first' : '', isLast ? 'formation-stop--last' : '', service ? 'is-service' : ''].filter(Boolean).join(' ');
        return `${daySeparator}
            <section class="formation-stop ${stopClass}" data-stop-index="${fIdx ?? ''}" data-row-index="${idx}" data-trip-index="${row.tripIndex ?? ''}">
                <button class="formation-stop-row ${cancelled ? 'stop-cancelled' : ''}" type="button" data-formation-index="${fIdx ?? ''}" ${fIdx === undefined ? 'disabled' : ''}>
                    <span class="chain-times">${times}</span>
                    <span class="chain-marker"><span class="chain-dot"></span></span>
                    ${rowBody}
                    ${fIdx === undefined ? '<span></span>' : '<span class="stop-arrow" aria-hidden="true">›</span>'}
                </button>
                ${fIdx === undefined ? '' : `<div class="formation-panel" id="formation-panel-${fIdx}"></div>`}
            </section>`;
    }).join('');

    chain.querySelectorAll('.formation-stop-row:not([disabled])').forEach((row) => {
        row.addEventListener('click', (event) => {
            if (event.target.closest('a')) return;
            toggleStop(Number(row.dataset.formationIndex));
        });
    });

    const now = Date.now();
    let openIndex = rows.findIndex((row, rowIndex) => row.fIdx !== undefined && (() => {
        const stop = stops[row.fIdx];
        const time = rowIndex === rows.length - 1 ? row.arrival?.timetabled || stop.arrivalTime : row.departure?.timetabled || stop.departureTime;
        return time && new Date(time).getTime() >= now;
    })());
    toggleStop(openIndex >= 0 ? rows[openIndex].fIdx : (rows.find(row => row.fIdx !== undefined)?.fIdx ?? -1));
    setupTimeRows();
    updateVehicleMarker();
}

function setupTimeRows() {
    document.querySelectorAll('.time-row').forEach((row) => {
        bindTimeToggle(row, row.querySelector('.ps-time'), row.querySelector('.delay-badge'));
    });
    startCountdownTicker();
}

function toggleStop(stopIdx) {
    const openStop = document.querySelector('.formation-stop.is-open')?.dataset.stopIndex;
    if (String(stopIdx) === openStop) stopIdx = -1;
    document.querySelectorAll('.formation-stop').forEach((stop) => {
        const formationIndex = stop.dataset.stopIndex;
        const open = formationIndex !== '' && Number(formationIndex) === stopIdx;
        stop.classList.toggle('is-open', open);
        const panel = stop.querySelector('.formation-panel');
        if (!panel) return;
        if (open) {
            panel.innerHTML = renderFormationStrip(stopIdx);
        } else {
            panel.innerHTML = '';
        }
    });
    updateVehicleMarker();
}

function updateVehicleMarker() {
    const chain = document.getElementById('stopChain');
    const trip = window.formationData?.trip;
    if (!chain || !trip?.stops?.length || typeof window.calculateVehiclePosition !== 'function') return;

    let marker = chain.querySelector('.vehicle-position-marker');
    if (!marker) {
        marker = document.createElement('span');
        marker.className = 'vehicle-position-marker';
        marker.title = 'Aktuelle Zugposition';
        chain.appendChild(marker);
    }

    const position = window.calculateVehiclePosition(trip.stops, new Date(), trip);
    if (!position) {
        marker.hidden = true;
        return;
    }

    const rows = [...chain.querySelectorAll('.formation-stop')];
    const currentRow = rows.find((row) => Number(row.dataset.tripIndex) === position.stopIndex);
    if (!currentRow) {
        marker.hidden = true;
        return;
    }
    const nextRow = position.nextStopIndex === undefined
        ? currentRow
        : rows.find((row) => Number(row.dataset.tripIndex) === position.nextStopIndex) || currentRow;
    const chainRect = chain.getBoundingClientRect();
    const currentDot = currentRow.querySelector('.chain-dot').getBoundingClientRect();
    const nextDot = nextRow.querySelector('.chain-dot').getBoundingClientRect();
    const progress = position.progress || 0;
    const currentY = currentDot.top + currentDot.height / 2 - chainRect.top;
    const nextY = nextDot.top + nextDot.height / 2 - chainRect.top;
    marker.style.top = `${currentY + (nextY - currentY) * progress}px`;
    marker.style.left = `${currentDot.left + currentDot.width / 2 - chainRect.left}px`;
    marker.hidden = false;
}

function renderFormationStrip(stopIdx) {
    const { vehicles, parserData } = formationForStop(stopIdx);
    const stop = window.formationData.stops[stopIdx];
    const parsed = parserData.length === vehicles.length ? parserData : [];
    if (parserData.length && !parsed.length) {
        console.warn('FormationShort und Wagenanzahl stimmen nicht überein.');
    }
    const available = vehicles.map((vehicle, index) => ({
        vehicle,
        stopData: vehicle ? stopEntryFor(vehicle, stop) : { sectors: parsed[index]?.sector },
        index
    }));
    const ordered = orderedFormation(available.map((item) => item.vehicle), parsed)
        .map((item) => ({ ...available[item.sourceIndex], sourceIndex: item.sourceIndex, parsed: item.parsed }));
    console.table(ordered.map((item, index) => ({
        anzeige: index,
        nummer: item.vehicle?.number ?? null,
        position: item.vehicle?.position ?? null,
        accessToPrevious: item.stopData?.accessToPreviousVehicle ?? null
    })));
    for (const key of window.wagonRegistry.keys()) {
        if (key.startsWith(`${stopIdx}-`)) window.wagonRegistry.delete(key);
    }
    const sectors = [];
    ordered.forEach((item, index) => {
        const sector = item.parsed?.sector || (item.stopData.sectors || '').charAt(0);
        const previous = sectors[sectors.length - 1];
        if (previous && previous.sector === sector) previous.count++;
        else sectors.push({ sector, count: 1 });
    });
    const sectorHtml = sectors.map(group => `<span class="sector-group" style="--span:${group.count}">${group.sector ? `<b><span>Sektor ${group.sector}</span></b>` : ''}</span>`).join('');
    const goals = stop.vehicleGoals || [];
    const direction = goals.length === 1
        ? `Richtung ${goalName(goals[0])} ${DIRECTION_ARROW}`
        : goals.length > 1 ? `Fahrtrichtung ${DIRECTION_ARROW}` : '';
    const directionClass = FLIP_DIRECTION ? 'formation-direction--right' : 'formation-direction--left';
    const goalLabels = goals.length > 1 ? renderGoalLabels(goals, parserData, ordered.length, stopLabel(stop.uic, stop.name), ordered) : '';
    const wagonHtml = ordered.map((item, index) => {
        if (item.vehicle) window.wagonRegistry.set(`${stopIdx}-${index}`, item.vehicle);
        return renderWagon(item.vehicle, item.stopData, item.index, index, ordered, stopIdx);
    }).join('');
    const meta = window.formationData.metaInformation || {};
    const lastUpdate = meta.lastUpdate ? formatTime(meta.lastUpdate) : '';
    const hints = window.formationData.hints;
    const wagonCols = ordered.map((item) => `calc(var(--wagon-w) * ${wagonScale(item.vehicle)})`).join(' ');
    return `<div class="formation-strip" style="--wagon-count:${ordered.length}; --wagon-cols:${wagonCols}">
        ${direction ? `<div class="formation-direction ${directionClass}">${direction}</div>` : ''}
        <div class="formation-scroll"><div class="formation-inner">
            <div class="sector-bar">${sectorHtml}</div>
            ${goalLabels}
            <div class="wagon-row">${wagonHtml}</div>
        </div></div>
        <div class="formation-meta">
            ${meta.length ? `Länge ${meta.length} m` : ''}${meta.numberSeats ? ` · ${meta.numberSeats} Sitzplätze` : ''}${lastUpdate ? ` · Stand ${lastUpdate}` : ''}
        </div>
        ${hints ? `<div class="formation-hints">${Array.isArray(hints) ? hints.map(hint => `<span>${typeof hint === 'string' ? hint : JSON.stringify(hint)}</span>`).join('') : JSON.stringify(hints)}</div>` : ''}
    </div>`;
}

// Breite proportional zur Fahrzeuglänge; 22 m entsprechen der Grundbreite.
// Die Untergrenze hält kurze Fahrzeuge lesbar. Ohne Längenangabe: Faktor 1.
function wagonScale(vehicle) {
    const length = Number(vehicle?.vehicleProperties?.length);
    if (!(length > 0)) return 1;
    return Math.round(Math.max(0.65, length / 22) * 1000) / 1000;
}

function goalName(goal) {
    const destination = goal.destinationStopPoint;
    if (destination?.name) return destination.name;
    if (destination?.uic) return stopLabel(destination.uic);
    return stopLabel(
        goal.toStop?.uic || goal.stopPoint?.uic,
        goal.toStop?.name || goal.stopPoint?.name || goal.name || goal.destination
    );
}

function renderGoalLabels(goals, parserData, wagonCount, stopName, ordered) {
    const counted = [
        parserData.filter((token) => token.counted).length,
        parserData.filter((token) => token.counted && token.type !== 'loco').length,
        parserData.length
    ];
    const maxPosition = Math.max(...goals.map((goal) => Number(goal.toVehicleAtPosition) || 0));
    counted.push(wagonCount);
    const total = counted.find((count) => count === maxPosition);
    if (!total) {
        console.warn('Zugteil-Ziele passen nicht zur Wagenreihung. Fallback über vehicle.position', {
            halt: stopName,
            maxPosition,
            counted,
            wagonCount,
            goals: goals.length
        });
        console.table(ordered.map((item, index) => ({
            anzeige: index,
            nummer: item.vehicle?.number ?? null,
            position: item.vehicle?.position ?? null,
            typ: item.parsed?.type ?? null
        })));
        const fallbackGroups = goals.map((goal) => {
            const from = Number(goal.fromVehicleAtPosition);
            const to = Number(goal.toVehicleAtPosition);
            const indexes = ordered
                .map((item, index) => ({ item, index }))
                .filter(({ item }) => Number.isFinite(from) && Number.isFinite(to)
                    && item.vehicle?.position >= from && item.vehicle.position <= to)
                .map(({ index }) => index);
            if (!indexes.length) return '';
            const first = Math.min(...indexes);
            const last = Math.max(...indexes);
            return `<span class="goal-group" style="grid-column:${first + 1} / span ${last - first + 1}">${goalName(goal)}</span>`;
        }).join('');
        return fallbackGroups ? `<div class="goal-bar" style="--wagon-count:${wagonCount}">${fallbackGroups}</div>` : '';
    }
    return `<div class="goal-bar" style="--wagon-count:${wagonCount}">${goals.map((goal) => {
        let from = Math.max(1, Number(goal.fromVehicleAtPosition) || 1);
        let to = Math.max(from, Number(goal.toVehicleAtPosition) || from);
        if (FLIP_DIRECTION) {
            [from, to] = [wagonCount - to + 1, wagonCount - from + 1];
        }
        return `<span class="goal-group" style="grid-column:${from} / span ${to - from + 1}">${goalName(goal)}</span>`;
    }).join('')}</div>`;
}

function iconSvg(type) {
    const paths = {
        wheelchair: '<circle cx="7" cy="3" r="2"/><path d="M7 7h3l2 3m-5-3-1 5 4 3m-4-3H4m3-5 4 5h3"/>',
        bike: '<circle cx="4" cy="14" r="2"/><circle cx="14" cy="14" r="2"/><path d="m4 14 3-7h4l3 7M7 7l-2-2h3m2 2 2-3"/>',
        stroller: '<circle cx="5" cy="15" r="1.5"/><circle cx="14" cy="15" r="1.5"/><path d="M4 13h8l2-7H6m0 0L5 3H3"/>'
    };
    return `<svg viewBox="0 0 18 18" aria-hidden="true">${paths[type]}</svg>`;
}

function renderWagon(vehicle, stopData, vIdx, index, ordered, stopIdx) {
    if (!vehicle) {
        const parsed = ordered[index].parsed || {};
        return `<div class="wagon-unit wagon-placeholder"><span class="wagon-card wagon-empty"><span class="wagon-badges">${parsed.kind || parsed.classes || ''}</span>${parsed.number ? `<span class="wagon-number">${parsed.number}</span>` : ''}</span><span class="wagon-icons"></span>${index < ordered.length - 1 ? '<span class="wagon-connection"></span>' : ''}</div>`;
    }
    const props = vehicle.vehicleProperties || {};
    const accessibility = props.accessibilityProperties || {};
    const parsed = ordered[index].parsed;
    const classes = parsed?.classes || `${props.number1class > 0 ? '1' : ''}${props.number2class > 0 ? '2' : ''}`;
    const isLoco = parsed?.type === 'loco';
    const hasSeats = props.number1class > 0 || props.number2class > 0 || props.numberRestaurantSpace > 0;
    const nextItem = ordered[index + 1];
    const transitionOpen = !nextItem || (() => {
        const a = ordered[index];
        const b = nextItem;
        return a.parsed?.type === 'loco'
            || b.parsed?.type === 'loco'
            || !a.vehicle
            || !b.vehicle
            || !(a.stopData?.accessToPreviousVehicle === false
                && b.stopData?.accessToPreviousVehicle === false);
    })();
    const restaurantUnserved = parsed?.unserved === true || props.trolleyStatus === 'RestaurantUnbedient';
    const restaurantClass = restaurantUnserved ? ' is-unserved' : '';
    const restaurantTitle = restaurantUnserved ? ' title="Restaurant nicht bedient"' : '';
    const restaurantCode = parsed?.code?.startsWith('W') ? parsed.code : props.numberRestaurantSpace > 0 ? 'W' : '';
    const restaurantBadge = restaurantCode ? `<span class="class-badge restaurant${restaurantClass}"${restaurantTitle}>${restaurantCode}</span>` : '';
    const badges = isLoco ? '<span class="wagon-kind">Lok</span>' : parsed?.label ? `<span class="wagon-kind" title="${parsed.kind === 'WL' ? 'Schlafwagen' : parsed.kind === 'CC' ? 'Liegewagen' : ''}">${parsed.label}</span>` : `${restaurantBadge}${classes.includes('1') ? '<span class="class-badge first">1</span>' : ''}${classes.includes('2') ? '<span class="class-badge second">2</span>' : ''}`;
    const icons = [
        (parsed?.attrs.has('BHP') || accessibility.numberWheelchairSpaces > 0 || accessibility.wheelchairToilet || props.pictoProperties?.wheelchairPicto) ? iconSvg('wheelchair') : '',
        (!isLoco && (parsed?.attrs.has('VH') || parsed?.attrs.has('VR') || props.bikePlatform || props.pictoProperties?.bikePicto)) ? BIKE_ICON : '',
        (parsed?.attrs.has('KW') || props.pictoProperties?.strollerPicto) ? iconSvg('stroller') : '',
        (parsed?.attrs.has('NF') || props.lowFloorTrolley) ? '<strong>NF</strong>' : ''
    ].filter(Boolean).join('');
    const number = Number(vehicle.number) > 0 ? vehicle.number : parsed?.number || '';
    const currentStop = window.formationData.stops[stopIdx];
    const willBePutAwayHere = props.vehicleWillBePutAway === true
        && vehicleRange(vehicle).to?.uic === currentStop?.uic;
    // Fahrzeug endet vor dem Zielbahnhof des Zuges (wird hier abgehängt)
    const lastStop = window.formationData.stops.at(-1);
    const endsHere = vehicleRange(vehicle).to?.uic === currentStop?.uic
        && currentStop?.uic !== lastStop?.uic;
    const nextNumber = props.vehicleRelation?.nextVehicleJourney?.trainMetaInformation?.trainNumber;
    const status = props.closed === true ? 'gesperrt'
        : willBePutAwayHere ? 'wird abgestellt'
        : endsHere ? (nextNumber ? `ab hier ${nextNumber}` : 'endet hier')
        : '';
    return `<div class="wagon-unit" style="--wagon-scale:${wagonScale(vehicle)}">
        <button class="wagon-card ${isLoco ? 'wagon-loco' : ''} ${!hasSeats ? 'wagon-empty' : ''} ${props.numberRestaurantSpace > 0 ? 'wagon-restaurant' : ''}" type="button" data-stop-index="${stopIdx}" data-wagon-index="${index}" ${isLoco ? 'disabled' : ''}>
            <span class="wagon-class-bar"></span><span class="wagon-badges">${badges}</span><span class="wagon-number">${number}</span>${status ? `<small class="wagon-status">${status}</small>` : ''}
        </button>
        <span class="wagon-icons">${icons}</span>
        ${index < ordered.length - 1 ? `<span class="wagon-connection ${transitionOpen ? '' : 'is-closed'}"></span>` : ''}
    </div>`;
}

function showDetails(vehicle, stop) {
    const props = vehicle.vehicleProperties || {};
    const accessibility = props.accessibilityProperties || {};
    const stopData = stopEntryFor(vehicle, stop);
    const willBePutAwayHere = props.vehicleWillBePutAway === true
        && vehicleRange(vehicle).to?.uic === stop?.uic;
    const parsed = parseFormationShort(stop.formationShort?.formationShortString)
        .find((item) => item.number !== null && Number(vehicle.number) === item.number);
    const parserChips = parsed ? [...parsed.attrs].map((attr) => `<span class="attribute-chip">${attr}</span>`).join('') : '';

    // Die "vehicle.number" entspricht der Anzeigennummer (Perron), 
    // "vehicle.position" ist die physische Reihung (z.B. 1. Wagen ab Lok).
    let html = `
        <div class="modal-title">
            <div class="modal-title-main">${vehicle.vehicleIdentifier.typeCodeName}</div>
            <div class="modal-title-meta">
                <span class="modal-badges">${parsed?.code?.startsWith('W') ? `<span class="class-badge restaurant${(parsed.unserved === true || props.trolleyStatus === 'RestaurantUnbedient') ? ' is-unserved' : ''}"${(parsed.unserved === true || props.trolleyStatus === 'RestaurantUnbedient') ? ' title="Restaurant nicht bedient"' : ''}>${parsed.code}</span>` : props.numberRestaurantSpace > 0 ? `<span class="class-badge restaurant${props.trolleyStatus === 'RestaurantUnbedient' ? ' is-unserved' : ''}"${props.trolleyStatus === 'RestaurantUnbedient' ? ' title="Restaurant nicht bedient"' : ''}>W</span>` : ''}${props.number1class > 0 ? '<span class="class-badge first">1</span>' : ''}${props.number2class > 0 ? '<span class="class-badge second">2</span>' : ''}${parsed?.kind ? `<span class="wagon-kind">${parsed.kind}</span>` : ''}${accessibility.numberWheelchairSpaces > 0 || accessibility.wheelchairToilet ? iconSvg('wheelchair') : ''}${props.bikePlatform ? BIKE_ICON : ''}${props.pictoProperties?.strollerPicto ? iconSvg('stroller') : ''}${props.lowFloorTrolley ? '<strong>NF</strong>' : ''}${parserChips}</span>
                ${Number(vehicle.number) > 0 ? `Wagen ${vehicle.number}` : ''} (Pos. ${vehicle.position || '-'})
                ${props.closed === true ? '<span class="wagon-status">gesperrt</span>' : ''}${willBePutAwayHere ? '<span class="wagon-status">wird abgestellt</span>' : ''}
            </div>
        </div>

        <div class="modal-grid">
            <div class="detail-group">
                <div class="detail-group-title">Allgemein</div>
                ${parsed?.kind ? `<div class="detail-row"><span class="detail-label">Art:</span> <span class="detail-value">${parsed.kind} · ${vehicle.vehicleIdentifier?.typeCodeName || '-'}</span></div>` : ''}
                <div class="detail-row"><span class="detail-label">Wagennummer:</span> <span class="detail-value">${vehicle.number || '-'}</span></div>
                <div class="detail-row"><span class="detail-label">Physische Position:</span> <span class="detail-value">${vehicle.position || '-'}</span></div>
                <div class="detail-row"><span class="detail-label">Tech. Wagennr.:</span> <span class="detail-value">${vehicle.vehicleIdentifier?.vehicleNumber || '-'}</span></div>
                <div class="detail-row"><span class="detail-label">EVN:</span> <span class="detail-value detail-value--small${vehicle.vehicleIdentifier?.evn ? ' copy-evn' : ''}"${vehicle.vehicleIdentifier?.evn ? ` role="button" tabindex="0" data-copy="${vehicle.vehicleIdentifier.evn}" title="Zum Kopieren tippen"` : ''}>${vehicle.vehicleIdentifier?.evn || '-'}</span></div>
                ${vehicle.vehicleIdentifier?.parentEvn ? `<div class="detail-row"><span class="detail-label">Parent-EVN:</span> <span class="detail-value detail-value--small copy-evn" role="button" tabindex="0" data-copy="${vehicle.vehicleIdentifier.parentEvn}" title="Zum Kopieren tippen">${vehicle.vehicleIdentifier.parentEvn}</span></div>` : ''}
                <div class="detail-row"><span class="detail-label">Velohaken:</span> <span class="detail-value">${props.numberBikeHooks || 0}</span></div>
                <div class="detail-row"><span class="detail-label">Verkehrt ab/bis:</span> <span class="detail-value">${vehicleRange(vehicle).from?.name || '-'} / ${vehicleRange(vehicle).to?.name || '-'}</span></div>
                ${props.vehicleWillBePutAway === true ? `<div class="detail-row"><span class="detail-label">Wird abgestellt in:</span> <span class="detail-value">${stopLabel(props.toStop?.uic, props.toStop?.name)}</span></div>` : ''}
                ${((props.trolleyStatus && props.trolleyStatus !== 'Normal') && props.trolleyStatus !== 'RestaurantUnbedient') ? `<div class="detail-row"><span class="detail-label">Zustand:</span> <span class="detail-value">${props.trolleyStatus}</span></div>` : ''}
                ${(parsed?.unserved || props.trolleyStatus === 'RestaurantUnbedient') ? '<div class="detail-row"><span class="detail-label">Restaurant:</span> <span class="detail-value">nicht bedient</span></div>' : ''}
                <div class="detail-row"><span class="detail-label">Länge:</span> <span class="detail-value">${props.length || '-'} m</span></div>
                <div class="detail-row"><span class="detail-label">Sektoren:</span> <span class="detail-value">${stopData?.sectors || '-'}</span></div>
            </div>

            <div class="detail-group">
                <div class="detail-group-title">Plätze</div>
                <div class="detail-row"><span class="detail-label">1. Klasse:</span> <span class="detail-value">${props.number1class || 0}</span></div>
                <div class="detail-row"><span class="detail-label">2. Klasse:</span> <span class="detail-value">${props.number2class || 0}</span></div>
                <div class="detail-row"><span class="detail-label">Restaurant:</span> <span class="detail-value">${props.numberRestaurantSpace || 0}</span></div>
                <div class="detail-row"><span class="detail-label">Betten:</span> <span class="detail-value">${props.numberBeds || 0}</span></div>
            </div>

            <div class="detail-group">
                <div class="detail-group-title">Barrierefreiheit</div>
                <div class="detail-row"><span class="detail-label">Rollstuhlplätze:</span> <span class="detail-value">${accessibility.numberWheelchairSpaces || 0}</span></div>
                <div class="detail-row"><span class="detail-label">1. Kl. Rollstuhl:</span> <span class="detail-value">${accessibility.numberWheelchairSpaces1class || 0}</span></div>
                <div class="detail-row"><span class="detail-label">2. Kl. Rollstuhl:</span> <span class="detail-value">${accessibility.numberWheelchairSpaces2class || 0}</span></div>
                <div class="detail-row"><span class="detail-label">Behindertenkompartiment:</span> <span class="detail-value">${accessibility.disabledCompartment ? '✓' : '✗'}</span></div>
            </div>

            <div class="detail-group">
                <div class="detail-group-title">Einstieg & WC</div>
                <div class="detail-row"><span class="detail-label">Klapprampe:</span> <span class="detail-value">${accessibility.wheelchairSymbolProperties?.foldingRamp ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Brückenlösung:</span> <span class="detail-value">${accessibility.wheelchairSymbolProperties?.gapBridging ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Einstiegshöhe:</span> <span class="detail-value">${accessibility.wheelchairSymbolProperties?.heightBoardingPlatform || 0} cm</span></div>
                <div class="detail-row"><span class="detail-label">Rollstuhl-WC:</span> <span class="detail-value">${accessibility.wheelchairToilet ? '✓' : '✗'}</span></div>
            </div>

            <div class="detail-group">
                <div class="detail-group-title">Ausstattung</div>
                <div class="detail-row"><span class="detail-label">Klima:</span> <span class="detail-value">${props.climated ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Velo-Plattform:</span> <span class="detail-value">${props.bikePlatform ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Notrufsystem:</span> <span class="detail-value">${props.emergencyCallSystem ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Niederflur Wagen:</span> <span class="detail-value">${props.lowFloorTrolley ? '✓' : '✗'}</span></div>
            </div>

            <div class="detail-group">
                <div class="detail-group-title">Piktogramme</div>
                <div class="detail-row"><span class="detail-label">Velo:</span> <span class="detail-value">${props.pictoProperties?.bikePicto ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Familie:</span> <span class="detail-value">${props.pictoProperties?.familyZonePicto ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Business:</span> <span class="detail-value">${props.pictoProperties?.businessZonePicto ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Kinderwagen:</span> <span class="detail-value">${props.pictoProperties?.strollerPicto ? '✓' : '✗'}</span></div>
                <div class="detail-row"><span class="detail-label">Rollstuhl:</span> <span class="detail-value">${props.pictoProperties?.wheelchairPicto ? '✓' : '✗'}</span></div>
            </div>
        </div>
    `;

    document.getElementById('modal-body').innerHTML = html;
    
    // Overlay anzeigen
    const overlay = document.getElementById('modal-overlay');
    overlay.classList.add('active');
}

function formatTime(timeString) {
    try {
        const date = new Date(timeString);
        return date.toLocaleTimeString('de-CH', { hour: '2-digit', minute: '2-digit' });
    } catch {
        return '-';
    }
}