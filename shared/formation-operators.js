// Einzige Definition der Betreiber mit Formationsdaten. Alle Module greifen hierauf zu:
// Abfahrten, Ankünfte, Trip-Kopf, Formationssuche und Fahrzeugsuche.
//
// evu:   Kürzel für die Formation-API (Parameter "evu", siehe /formation/betreiber.txt)
// code:  TOC-Code, in OJP als OperatorRef "ojp:33" o. ä.
// label: Anzeigename
// Einträge ohne code kennen nur die Formation-API, in OJP lassen sie sich nicht zuordnen.
// Sie dienen der Formationssuche und kommen für Links in den Tafeln nicht infrage.
// Die Reihenfolge ist die Abfragereihenfolge der Formationssuche bei "EVU: alle".
export const FORMATION_OPERATORS = [
    { evu: 'SBBP', code: '11', label: 'SBB' },
    { evu: 'SOB', code: '82', label: 'SOB' },
    { evu: 'BLSP', code: '33', label: 'BLS' },
    { evu: 'TPF', code: '53', label: 'TPF' },
    { evu: 'RhB', code: '72', label: 'RhB' },
    { evu: 'THURBO', code: '65', label: 'THURBO' },
    { evu: 'TRN', code: '73', label: 'TRN' },
    { evu: 'ZB', code: '86', label: 'ZB' },
    { evu: 'MBC', code: null, label: 'MBC' },
    { evu: 'OeBB', code: null, label: 'OeBB' },
    { evu: 'VDBB', code: null, label: 'VDBB' },
    { evu: 'CJ', code: '43', label: 'CJ' },
];

// Betreiber, die sich über den OperatorRef erkennen lassen
export const OJP_FORMATION_OPERATORS = FORMATION_OPERATORS.filter((operator) => operator.code);

// Alle EVU-Kürzel für die Formation-API in Abfragereihenfolge
export const FORMATION_EVU_NAMES = FORMATION_OPERATORS.map((operator) => operator.evu);

// OperatorRef ("ojp:33", "33", "blsp", "bls", "sbb") zum Betreiber, sonst null
export function findOperator(ref) {
    const value = String(ref ?? '').trim().toLowerCase().replace(/^ojp:/, '');
    if (!value) return null;
    return OJP_FORMATION_OPERATORS.find((operator) =>
        operator.code === value || operator.evu.toLowerCase() === value || operator.label.toLowerCase() === value) || null;
}

// TOC-Code eines OperatorRef. Ohne Betreiber mit Formationsdaten bleibt es die Zahl bzw. der Text selbst.
export function operatorCode(ref) {
    const operator = findOperator(ref);
    return operator ? operator.code : String(ref ?? '').trim().toLowerCase().replace(/^ojp:/, '');
}

export function hasFormationSupport(ref) {
    return findOperator(ref) !== null;
}

// EVU-Kürzel für die Formation-API aus OperatorRef, sonst ''
export function evuFromOperatorRef(ref) {
    return findOperator(ref)?.evu || '';
}

// EVU-Kürzel aus TOC-Code, sonst ''
export function evuFromCode(code) {
    return OJP_FORMATION_OPERATORS.find((operator) => operator.code === String(code ?? '').trim())?.evu || '';
}

// TOC-Code aus EVU-Kürzel (Groß-/Kleinschreibung egal), sonst ''
export function codeFromEvu(evu) {
    return OJP_FORMATION_OPERATORS.find((operator) => operator.evu.toLowerCase() === String(evu ?? '').trim().toLowerCase())?.code || '';
}
