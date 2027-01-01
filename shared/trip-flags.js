// Ergänzt die Halte einer Abfahrts- oder Ankunftstafel um die Flags „nur Ein-“ bzw. „nur Aussteigen“.
// Die StopEvent-Antwort der API liefert diese Flags nicht, die TripInfo-Antwort schon.
// Geladen wird pro Fahrt und Betriebstag nur einmal, beim ersten Aufklappen.

import { fetchTripInfo } from '../trip/trip-api-client.js';

const tripCache = new Map();

function loadTrip(journeyRef, operatingDay) {
    const key = `${journeyRef}|${operatingDay}`;
    if (!tripCache.has(key)) {
        tripCache.set(key, fetchTripInfo(journeyRef, operatingDay).catch(() => null));
    }
    return tripCache.get(key);
}

export async function applyTripFlags(dep, operatingDay) {
    if (!dep?.journeyRef || dep.tripFlagsApplied) return;
    const trip = await loadTrip(dep.journeyRef, operatingDay);
    if (!trip?.stops) return;
    const byRef = new Map(trip.stops.map((stop) => [stop.stopPointRef, stop]));
    const calls = [...(dep.calls?.previous || []), dep.calls?.current, ...(dep.calls?.onward || [])].filter(Boolean);
    calls.forEach((call) => {
        const stop = byRef.get(call.stopRef);
        if (!stop) return;
        call.noBoardingAtStop = stop.noBoardingAtStop === true;
        call.noAlightingAtStop = stop.noAlightingAtStop === true;
    });
    dep.tripFlagsApplied = true;
}
