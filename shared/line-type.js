// Ermittelt den data-type eines .line-badge (Farbe siehe line-badge.css).
// Eine Quelle für Abfahrten, Ankünfte und Trip. Der Betreiber wird über den Namen
// aus der GTFS-agency.txt erkannt (shared/operators.js), nicht über einzelne ojp-IDs.
import { getOperatorName } from './operators.js';

// Buslinien mit eigener Farbe in line-badge.css
const VBZ_COLORED_BUSES = new Set(['31', '32', '33', '46', '61', '62', '72', '80', '89', '301', '302', '303', '304', '305', '306', '307', '308', '309', '314', '317', '325']);
const COMPOSITE_LINE_TYPES = new Set(['EC', 'EN', 'GPX', 'IC', 'IR', 'IRLEX', 'IRLIX', 'LIX', 'NJ', 'RJX']);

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
    const compositeType = `${cleanCat}${lineStr.toUpperCase()}`;
    if (COMPOSITE_LINE_TYPES.has(compositeType)) return compositeType;
    return cleanCat;
}

function categoryFromRouteType(routeType) {
    const value = String(routeType ?? '').trim();
    if (!value) return '';
    const type = Number(value);
    if (!Number.isFinite(type)) return '';
    if (type === 0 || (type >= 900 && type < 1000)) return 'T';
    if (type === 3 || type === 11 || (type >= 200 && type < 300) || (type >= 700 && type < 900)) return 'B';
    if (type === 4 || (type >= 1000 && type < 1100)) return 'BAT';
    if (type === 7 || (type >= 1300 && type < 1400)) return 'FUN';
    return '';
}

export function gtfsLine({ shortName = '', routeDesc = '', routeType = '' } = {}) {
    const short = String(shortName || '').trim();
    const desc = String(routeDesc || '').trim();
    const descCategory = /^[A-Za-z]{1,5}$/.test(desc)
        ? desc.toUpperCase()
        : /^panorama[\s-]*express$/i.test(desc) ? 'PE' : '';
    if (descCategory) {
        const line = short.replace(/\s+/g, '');
        return {
            category: descCategory,
            line: line.toUpperCase().startsWith(descCategory) ? line.slice(descCategory.length) : line,
        };
    }

    const namedLine = short.match(/^([A-Za-z]+)\s*(\S.*)$/);
    if (namedLine) {
        return { category: namedLine[1].toUpperCase(), line: namedLine[2].replace(/\s+/g, '') };
    }

    const category = categoryFromRouteType(routeType);
    if (category) return { category, line: short };

    const categoryOnly = short.match(/^([A-Za-z]+)$/);
    return categoryOnly
        ? { category: categoryOnly[1].toUpperCase(), line: '' }
        : { category: '', line: short };
}
