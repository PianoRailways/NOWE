// Fallback für die Kategorie (B, T, ...), wenn die API weder ProductCategory
// noch Mode/ShortName liefert. Das kommt bei ungeplanten Zusatzfahrten vor,
// die nur über Echtzeit eingespielt wurden. Dann bleibt nur der Verkehrsmittel-Typ.
const MODE_TO_CATEGORY = {
    bus: 'B',
    coach: 'B',
    tram: 'T'
};

// Gibt z.B. "B" für PtMode "bus" zurück, sonst null.
export function categoryFromMode(service) {
    const ptMode = service?.getElementsByTagName('PtMode')[0]?.textContent?.trim().toLowerCase();
    return (ptMode && MODE_TO_CATEGORY[ptMode]) || null;
}
