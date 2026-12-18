// Perlschnur für die aufgeklappte Zeile der Abfahrts- und Ankunftstafel.
// Gleiches Markup und gleiches CSS (shared/stop-chain.css) wie Trip und Formation.

function esc(value) {
    return String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function clock(iso) {
    const match = iso ? String(iso).match(/T(\d{2}):(\d{2})/) : null;
    return match ? `${match[1]}:${match[2]}` : '';
}

function delayBadge(minutes, display) {
    if (!minutes || !display) return '';
    const cls = minutes < 0 ? ' delay-badge--early' : minutes < 1 ? ' delay-badge--minor' : '';
    return `<span class="delay-badge${cls}">${esc(display)}</span>`;
}

function timeRow(kind, iso, minutes, display, cancelled) {
    const time = clock(iso);
    if (!time) return '';
    return `<div class="time-row"><span class="ps-time ps-time--${kind}">${time}</span><span class="delay-slot">${cancelled ? '' : delayBadge(minutes, display)}</span></div>`;
}

function quayHtml(stop, label) {
    if (stop.platformChanged) {
        return `<span class="quay-label">${label}</span><del class="planned-quay">${esc(stop.plannedPlatform)}</del><strong class="estimated-quay">${esc(stop.estimatedPlatform)}</strong>`;
    }
    return stop.platform ? `<span class="quay-label">${label}</span><span class="current-quay">${esc(stop.platform)}</span>` : '';
}

function badges(stop) {
    const service = stop.noBoardingAtStop && stop.noAlightingAtStop;
    let html = '';
    if (stop.cancelled) html += '<span class="badge badge--cancelled">Ausfall</span>';
    if (service) html += '<span class="badge badge--service">Diensthalt</span>';
    if (stop.requestStop) html += '<span class="request-stop-badge">HaV</span>';
    if (stop.noBoardingAtStop && !stop.noAlightingAtStop) html += '<span class="badge badge--restrict">SD</span>';
    if (stop.noAlightingAtStop && !stop.noBoardingAtStop) html += '<span class="badge badge--restrict">SM</span>';
    return html;
}

// stops: Halte mit type 'previous' | 'current' | 'onward'
// pos: Ergebnis von computeTrainPosition ({ state: 'at-stop' | 'between' | 'unknown', ... })
// options.quayLabel: 'Gl.' oder 'Kt.'
// options.clickIsoFallsBackToDeparture: bei der Ankunftstafel gilt die Abfahrtszeit, wenn keine Ankunft existiert
export function renderBoardChain(stops, pos, { quayLabel = 'Gl.', clickIsoFallsBackToDeparture = false } = {}) {
    const last = stops.length - 1;
    const rows = stops.map((stop, i) => {
        const clickable = (stop.type === 'onward' || stop.type === 'previous') && stop.stopRef;
        const service = stop.noBoardingAtStop && stop.noAlightingAtStop;
        const past = pos.state === 'at-stop' ? i < pos.stopIndex : pos.state === 'between' ? i <= pos.fromIndex : false;
        const live = pos.state === 'at-stop' && pos.stopIndex === i;
        const between = pos.state === 'between' && pos.fromIndex === i;
        const clickIso = stop.arrivalTime ?? (clickIsoFallsBackToDeparture ? stop.departureTime : '') ?? '';
        const classes = [
            'formation-stop',
            i === 0 ? 'formation-stop--first' : '',
            i === last ? 'formation-stop--last' : '',
            stop.type === 'current' ? 'is-current' : '',
            clickable ? 'chain-clickable' : '',
            service ? 'is-service' : '',
            past ? 'is-past' : '',
            live ? 'is-live' : ''
        ].filter(Boolean).join(' ');
        const attrs = clickable
            ? ` data-stop-ref="${esc(stop.stopRef)}" data-stop-name="${esc(stop.name)}" data-arrival-iso="${esc(clickIso)}"`
            : '';
        const nameClasses = ['stop-name', stop.unplannedStop ? 'stop-unplanned' : ''].filter(Boolean).join(' ');
        const times = timeRow('arr', stop.arrivalTime, stop.arrivalDelayMinutes, stop.arrivalDelayDisplay, stop.cancelled)
            + timeRow('dep', stop.departureTime, stop.departureDelayMinutes, stop.departureDelayDisplay, stop.cancelled);
        return `<div class="${classes}"${attrs}>
            <div class="formation-stop-row${stop.cancelled ? ' stop-cancelled' : ''}">
                <span class="chain-times">${times}</span>
                <span class="chain-marker"><span class="chain-dot"></span>${between ? '<span class="chain-between"></span>' : ''}</span>
                <span class="chain-stop-text"><span class="${nameClasses}">${esc(stop.name)}</span>${badges(stop)}</span>
                <span class="chain-quay">${quayHtml(stop, quayLabel)}</span>
                <span></span>
            </div>
        </div>`;
    });
    return `<div class="stop-chain stop-chain--board">${rows.join('')}</div>`;
}
