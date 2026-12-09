import { withCountdownParam } from './countdown.js';
import { getLineType } from './line-type.js';

const FORMATION_OPERATOR_CODES = new Map([
    ['bls', 'BLSP'],
    ['blsp', 'BLSP'],
    ['sbb', 'SBBP'],
    ['sbbp', 'SBBP'],
    ['sob', 'SOB'],
    ['tpf', 'TPF'],
    ['rhb', 'RhB'],
    ['ojp:11', 'SBBP'],
    ['ojp:33', 'BLSP'],
    ['ojp:53', 'TPF'],
    ['ojp:72', 'RhB'],
    ['ojp:82', 'SOB'],
]);

export function renderTripHeader(trip, { links = 'trip' } = {}) {
    const operatorRef = String(trip.operatorRef || '').trim().toLowerCase();
    const evuCode = FORMATION_OPERATOR_CODES.get(operatorRef);
    const agencyName = trip.operatorName || trip.operatorRef || '';
    const lineType = getLineType({ category: trip.category, line: trip.line, operatorRef: trip.operatorRef, operatorName: trip.operatorName });
    const lineBadge = `<span class="line-badge" data-type="${lineType}" operator="${trip.operatorRef || agencyName}" agency-name="${agencyName}" data-line="${trip.line || ''}">${trip.line || ''}</span>`;
    const operatingDay = trip.operatingDay || trip.journeyMeta?.operationDate || '';
    const href = links === 'formation'
        ? (trip.swissJourneyId
            ? withCountdownParam(`../trip/?sjyid=${encodeURIComponent(trip.swissJourneyId)}${operatingDay ? `&date=${encodeURIComponent(operatingDay)}` : ''}`)
            : '')
        : (evuCode && trip.trainNumber
            ? withCountdownParam(`/formation-new/?train=${encodeURIComponent(trip.trainNumber)}&evu=${encodeURIComponent(evuCode)}${operatingDay ? `&date=${encodeURIComponent(operatingDay)}` : ''}`)
            : '');
    const number = href
        ? `<a href="${href}" class="trip-header__num">${trip.trainNumber || ''}</a>`
        : `<span class="trip-header__num">${trip.trainNumber || ''}</span>`;
    return `<div class="trip-header">
        <div class="line-container">
            ${lineBadge}
            ${number}
        </div>
        <span class="trip-header__dest">→ ${trip.destination || ''}</span>
    </div>`;
}

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
})[char]);

// Trip-ID, Betreiber und Attribute als Fusszeile unter der Perlschnur, gleich wie in der Abfahrtstabelle.
// Die Trip-ID wird beim Antippen in die Zwischenablage kopiert.
export function renderTripMeta(trip) {
    if (!trip) return '';
    const parts = [];
    const tripId = trip.swissJourneyId || '';
    if (tripId) parts.push(`<span class="meta-journeyref" data-copy="${escapeHtml(tripId)}">${escapeHtml(tripId)}</span>`);
    if (trip.operatorName) {
        const ref = trip.operatorRef && trip.operatorRef !== trip.operatorName ? ` (${escapeHtml(trip.operatorRef)})` : '';
        parts.push(`<span class="meta-operator">Betreiber: ${escapeHtml(trip.operatorName)}${ref}</span>`);
    }
    if (trip.serviceAttributes?.length) {
        parts.push(`<span class="meta-attributes">Attribute: ${trip.serviceAttributes.map((attr) => escapeHtml(attr.text)).join(', ')}</span>`);
    }
    return parts.length ? `<div class="chain-meta-footer">${parts.join('<span class="meta-sep"> | </span>')}</div>` : '';
}

if (typeof document !== 'undefined' && !window.__tripMetaCopyBound) {
    window.__tripMetaCopyBound = true;
    document.addEventListener('click', (event) => {
        const el = event.target.closest?.('.meta-journeyref[data-copy]');
        if (!el) return;
        navigator.clipboard?.writeText(el.dataset.copy);
        const original = el.textContent;
        el.textContent = '✅ Kopiert!';
        setTimeout(() => { el.textContent = original; }, 1000);
    });
}
