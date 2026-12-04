function parseTime(value) {
    if (!value) return null;
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : new Date(value.getTime());
    if (typeof value !== 'string') return null;

    const trimmed = value.trim();
    if (!trimmed) return null;
    const directDate = new Date(trimmed);
    if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(trimmed)) {
        return Number.isNaN(directDate.getTime()) ? null : directDate;
    }

    const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/);
    if (!match) return Number.isNaN(directDate.getTime()) ? null : directDate;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6] || 0);
    const millisecond = Number((match[7] || '').padEnd(3, '0') || 0);
    const utcGuess = Date.UTC(year, month - 1, day, hour, minute, second, millisecond);
    const formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Zurich',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hourCycle: 'h23'
    });
    const parts = Object.fromEntries(formatter.formatToParts(new Date(utcGuess))
        .filter(part => part.type !== 'literal')
        .map(part => [part.type, Number(part.value)]));
    const displayedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day,
        parts.hour, parts.minute, parts.second, millisecond);
    return new Date(utcGuess - (displayedAsUtc - utcGuess));
}

export function isCountdownDefault() {
    const value = new URLSearchParams(window.location.search).get('countdown');
    return value === 'true' || value === '1';
}

export function withCountdownParam(url) {
    if (!isCountdownDefault()) return url;
    const result = new URL(url, window.location.href);
    result.searchParams.set('countdown', 'true');
    return url.startsWith('http') ? result.href : `${result.pathname}${result.search}${result.hash}`;
}

export function formatCountdown(targetIso, now = new Date()) {
    const target = parseTime(targetIso);
    if (!target) return '';

    const totalSeconds = Math.round((target.getTime() - now.getTime()) / 1000);
    const absoluteSeconds = Math.abs(totalSeconds);
    const minutes = Math.floor(absoluteSeconds / 60);
    const seconds = absoluteSeconds % 60;
    const value = absoluteSeconds >= 60 && seconds === 0
        ? `${minutes}'`
        : `${minutes}:${String(seconds).padStart(2, '0')}`;
    return totalSeconds < 0 ? `vor ${value}` : `in ${value}`;
}

let countdownTicker = null;
let countdownVisibilityBound = false;

function updateCountdownElements() {
    if (document.hidden) return;
    if (!isCountdownDefault()) return;
    document.querySelectorAll('[data-cd-target]').forEach((element) => {
        if (element.dataset.cdTemp === '1') return;
        element.textContent = formatCountdown(element.dataset.cdTarget);
    });
}

export function startCountdownTicker() {
    if (!countdownVisibilityBound) {
        document.addEventListener('visibilitychange', updateCountdownVisibility);
        countdownVisibilityBound = true;
    }
    if (countdownTicker || document.hidden || !document.querySelector('[data-cd-target]')) return;
    updateCountdownElements();
    countdownTicker = window.setInterval(updateCountdownElements, 1000);
}

function updateCountdownVisibility() {
    if (document.hidden) {
        if (countdownTicker) window.clearInterval(countdownTicker);
        countdownTicker = null;
        return;
    }
    startCountdownTicker();
    updateCountdownElements();
}

const TIME_VIEW_MS = 5000;

function formatClockSeconds(value) {
    return new Intl.DateTimeFormat('de-CH', {
        timeZone: 'Europe/Zurich',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
    }).format(value);
}

// Klickfolge: Standard -> zweite Ansicht -> Prognosezeit -> Standard.
// Standard ist die Sollzeit mit Verspätung, mit ?countdown=true der Countdown.
export function bindTimeToggle(cell, time, badge) {
    if (!cell || !time || cell.dataset.cdBound === '1') return;
    cell.dataset.cdBound = '1';
    let step = 0;
    // Beim Live-Refresh wird das Badge neu erzeugt, darum jedes Mal neu suchen.
    const setBadge = (visible) => {
        const current = cell.querySelector?.('.delay-badge') || badge;
        if (current) current.style.display = visible ? '' : 'none';
    };

    const reset = () => {
        window.clearTimeout(cell._countdownTimeout);
        window.clearInterval(cell._countdownInterval);
        step = 0;
        delete time.dataset.cdTemp;
        time.style.fontStyle = '';
        const countdown = isCountdownDefault() && time.dataset.cdTarget;
        time.textContent = countdown
            ? formatCountdown(time.dataset.cdTarget)
            : time.dataset.clock || time.textContent;
        setBadge(!countdown);
    };

    cell.addEventListener('click', (event) => {
        event.stopPropagation();
        const target = time.dataset.cdTarget || cell.dataset.est || cell.dataset.tt;
        if (!target) return;
        const estimated = parseTime(cell.dataset.est);
        // Ohne Prognose gibt es keinen dritten Schritt.
        step = (step + 1) % (estimated ? 3 : 2);
        if (step === 0) {
            reset();
            return;
        }
        window.clearTimeout(cell._countdownTimeout);
        window.clearInterval(cell._countdownInterval);
        time.dataset.cdTemp = '1';
        const prognosis = step === 2;
        const showClock = !prognosis && isCountdownDefault();
        time.style.fontStyle = prognosis ? 'italic' : '';
        if (prognosis) time.textContent = formatClockSeconds(estimated);
        else if (showClock) time.textContent = time.dataset.clock || time.textContent;
        else {
            // Ziel jedes Mal neu lesen, damit auch ein Live-Refresh einfliesst.
            const tick = () => {
                const current = time.dataset.cdTarget || cell.dataset.est || cell.dataset.tt || target;
                time.textContent = formatCountdown(current) || time.textContent;
            };
            tick();
            cell._countdownInterval = window.setInterval(tick, 1000);
        }
        setBadge(showClock);
        cell._countdownTimeout = window.setTimeout(reset, TIME_VIEW_MS);
    });
}

export function parseCountdownTime(value) {
    return parseTime(value);
}

export function formatZurichDateTime(value) {
    const parts = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/Zurich',
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(value);
    const values = Object.fromEntries(parts
        .filter(part => part.type !== 'literal')
        .map(part => [part.type, part.value]));
    return {
        date: `${values.year}-${values.month}-${values.day}`,
        time: `${values.hour}:${values.minute}`
    };
}
