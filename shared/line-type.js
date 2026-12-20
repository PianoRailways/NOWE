// Ermittelt den data-type eines .line-badge (Farbe siehe line-badge.css).
// Eine Quelle für Abfahrten, Ankünfte und Trip. Der Betreiber wird über den Namen
// aus der GTFS-agency.txt erkannt (shared/operators.js), nicht über einzelne ojp-IDs.
import { getOperatorName } from './operators.js';

// Buslinien mit eigener Farbe in line-badge.css
const VBZ_COLORED_BUSES = new Set(['31', '32', '33', '46', '61', '62', '72', '80', '89', '301', '302', '303', '304', '305', '306', '307', '308', '309', '314', '317', '325']);

// "Verkehrsbetriebe Zürich", aber nicht "Verkehrsbetriebe Zürichsee und Oberland" (VZO)
const VBZ_NAME = /^Verkehrsbetriebe Zürich(?![\p{L}\d])/u;

export function getLineType({ category = '', line = '', operatorRef = '', operatorName = '' } = {}) {
    const cat = String(category || '');
    const lineStr = String(line || '');
    const cleanCat = cat.replace(/[0-9\s]/g, '').trim().toUpperCase();
    // Name aus der GTFS-Zuordnung hat Vorrang, sonst der von der API gelieferte Name
    const name = getOperatorName(operatorRef) || String(operatorName || '');

    // VBZ, Forchbahn (Tram 18) und Aargau Verkehr (Tram 20) sind im Zürcher Liniennetz gefärbt
    const isVbz = VBZ_NAME.test(name) || name.startsWith('Forchbahn');
    const isAvaTram = name.startsWith('Aargau Verkehr') && cleanCat === 'T';
    if (isVbz || isAvaTram) {
        if (cleanCat === 'T') return `VBZ-${lineStr}`;
        if (cleanCat === 'B' && VBZ_COLORED_BUSES.has(lineStr)) return `VBZ-${lineStr}`;
        return 'VBZ';
    }
    if (name.startsWith('PostAuto') && cat === 'RUB') return 'RUB-PAG';
    if (name.startsWith('PostAuto')) return 'PAG';
    if (name === 'Autoverkehr RhB') return 'RhB';
    return cleanCat;
}

// GTFS route_type (inkl. erweiterte Typen) auf die Kategorie, die OJP als PublishedServiceName/Mode liefern würde.
// Nur als Rückfall, wenn Linie und route_desc keine Kategorie hergeben (z.B. Buslinie "31").
function categoryFromRouteType(routeType) {
    const t = Number(routeType);
    if (!Number.isFinite(t)) return '';
    if (t === 0 || (t >= 900 && t < 1000)) return 'T';
    if (t === 3 || t === 11 || (t >= 200 && t < 300) || (t >= 700 && t < 900)) return 'B';
    if (t === 4 || (t >= 1000 && t < 1100)) return 'BAT';
    if (t === 7 || (t >= 1300 && t < 1400)) return 'FUN';
    return '';
}

// Linie und Kategorie aus den GTFS-Angaben einer Fahrt.
// route_desc (falls importiert) ist die Gattung, sonst die Buchstaben vor der Nummer in route_short_name
// ("IC5" -> IC, "S3" -> S, "SN4" -> SN), sonst der route_type.
// Rückgabe wie bei den OJP-Abfahrten: { cat, line } für getLineType() und die Badge-Beschriftung.
export function gtfsLine({ shortName = '', routeDesc = '', routeType = '' } = {}) {
    const short = String(shortName || '').trim();
    const desc = String(routeDesc || '').trim();
    const m = short.match(/^([A-Za-z]+)\s*(\S.*)?$/);
    let cat = '';
    let line = short;
    if (desc && /^[A-Za-z]{1,5}$/.test(desc)) {
        cat = desc.toUpperCase();
        line = short.replace(/\s+/g, '');
        // Kategorie aus route_desc getrennt halten, damit die Badge-Beschriftung sie ergänzen kann.
        if (line.toUpperCase().startsWith(cat)) line = line.slice(cat.length) || line;
    } else if (m) {
        cat = m[1].toUpperCase();
        line = (m[2] || '').replace(/\s+/g, '');
    } else {
        cat = categoryFromRouteType(routeType);
    }
    return { cat, line };
}
