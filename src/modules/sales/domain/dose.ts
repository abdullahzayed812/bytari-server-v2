/**
 * Clinic Dashboard V36 "حاسبة الجرعات" — the dose rules stored on an item and
 * the calculation itself (the design's `doseValidateRule8` / `doseCompute8`).
 *
 * SELF-CONTAINED (no imports): the mobile app keeps a byte-identical copy at
 * `mobile/src/features/doseCalculator/dose.ts`, so the number the vet sees is
 * the number the server re-computes and saves. Change both together.
 *
 * The calculator only does arithmetic on the vet's own recorded regimen — no
 * built-in doses, no recommendations — and it never moves stock.
 */

/** Item types that carry dose regimens (the design's medical `doseTypes8`). */
export const DOSE_ITEM_TYPES = [
  'VET_DRUG',
  'VACCINE',
  'THERAPEUTIC_DOSE',
  'VITAMINS',
  'SUPPLEMENT',
  'ANTIPARASITIC',
] as const;

/** `doseSpecies8`: أغنام · أبقار · ماعز · دواجن · قطط · كلاب · خيول · طيور أخرى · أسماك · أخرى. */
export const DOSE_SPECIES = [
  'SHEEP',
  'CATTLE',
  'GOAT',
  'POULTRY',
  'CAT',
  'DOG',
  'HORSE',
  'OTHER_BIRDS',
  'FISH',
  'OTHER',
] as const;
export type DoseSpecies = (typeof DOSE_SPECIES)[number];

/** `doseRoutes8`: عضلي · تحت الجلد · وريدي · فموي · ماء الشرب · العلف · موضعي · أخرى. */
export const DOSE_ROUTES = ['IM', 'SC', 'IV', 'ORAL', 'WATER', 'FEED', 'TOPICAL', 'OTHER'] as const;
export type DoseRoute = (typeof DOSE_ROUTES)[number];

/** `doseUnits8` (same order). */
export const DOSE_UNITS = [
  'mg/kg',
  'IU/kg',
  'ml/kg',
  'ml/10kg',
  'g/kg',
  'mg/head',
  'ml/head',
  'g/head',
  'tablet/head',
  'dose/head',
  'ml/L_water',
  'g/L_water',
  'g/kg_feed',
  'ml/kg_feed',
] as const;
export type DoseUnit = (typeof DOSE_UNITS)[number];

/** `doseConc8`. */
export const DOSE_CONC_UNITS = [
  'mg/ml',
  'mg/g',
  'mg/tablet',
  'IU/ml',
  'IU/g',
  'IU/tablet',
] as const;
export type DoseConcUnit = (typeof DOSE_CONC_UNITS)[number];

export const DOSE_BASES = ['PER_DOSE', 'PER_DAY'] as const;
export type DoseBasis = (typeof DOSE_BASES)[number];

export const DOSE_MODES = ['INDIVIDUAL', 'GROUP'] as const;
export type DoseMode = (typeof DOSE_MODES)[number];

export const MAX_DOSE_RULES = 20;

/** One regimen as stored ("نظام الجرعة"). Every text may be empty while it is a draft. */
export interface DoseRule {
  species: DoseSpecies | '';
  route: DoseRoute | '';
  indication: string;
  dose: string;
  unit: DoseUnit | '';
  basis: DoseBasis | '';
  frequency: string;
  days: string;
  source: string;
  warnings: string;
  withdrawMeat: string;
  withdrawMilk: string;
  withdrawEgg: string;
  /** "راجعت هذا النظام مع النشرة" — only kept true when the rule is complete. */
  reviewed: boolean;
}

/** What a rule is checked against: the item's own medical fields. */
export interface DoseProfile {
  itemType: string;
  activeIngredient: string | null;
  concentration: string | null;
  concUnit: DoseConcUnit | null;
}

export type DoseRuleIssue =
  | 'NOT_MEDICAL'
  | 'ACTIVE_MISSING'
  | 'CONC_INVALID'
  | 'INCOMPLETE'
  | 'FREQUENCY_INVALID'
  | 'DAYS_INVALID'
  | 'ROUTE_UNIT_MISMATCH'
  | 'BASIS_PER_DAY'
  | 'CONC_REQUIRED';

export type DoseInputIssue =
  | 'COUNT_INVALID'
  | 'GROUP_ONLY'
  | 'WATER_REQUIRED'
  | 'FEED_REQUIRED'
  | 'WEIGHT_REQUIRED'
  | 'CALC_FAILED'
  | 'OUT_OF_RANGE';

export class DoseInputError extends Error {
  constructor(readonly issue: DoseInputIssue) {
    super(issue);
    this.name = 'DoseInputError';
  }
}

export interface DoseInputs {
  count?: string | null;
  weight?: string | null;
  water?: string | null;
  feed?: string | null;
}

export type DoseOutputUnit = 'ml' | 'g' | 'tablet' | 'dose';

export interface DoseResult {
  amount: number;
  output: DoseOutputUnit;
  /** Per animal (at the average weight in a group); null for water / feed. */
  individual: number | null;
  group: boolean;
  basis: DoseBasis;
  daily: number | null;
  perDose: number | null;
  course: number | null;
  /** Product per litre of water / kg of feed. */
  mix: number | null;
  mixUnit: 'L' | 'kg' | null;
  viaWater: boolean;
  viaFeed: boolean;
}

/** `doseNum8`: a finite number > 0 (Arabic-Indic digits accepted). */
export function dosePositive(v: unknown): boolean {
  const n = doseNumber(v);
  return n !== null && n > 0;
}

export function doseNumber(v: unknown): number | null {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  const s = String(v)
    .trim()
    .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace('٫', '.');
  if (s === '' || !/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export const isDoseItemType = (t: string): boolean =>
  (DOSE_ITEM_TYPES as readonly string[]).includes(t);

const BY_WEIGHT: readonly string[] = ['mg/kg', 'IU/kg', 'ml/kg', 'ml/10kg', 'g/kg'];
export const doseUnitByWeight = (u: string): boolean => BY_WEIGHT.includes(u);
const isWaterUnit = (u: string): boolean => u.endsWith('_water');
const isFeedUnit = (u: string): boolean => u.endsWith('_feed');
const needsConcentration = (u: string): boolean => u.startsWith('mg/') || u.startsWith('IU/');

/** `doseValidateRule8` — the first problem, or null when the rule can be used. */
export function validateDoseRule(r: DoseRule, d: DoseProfile): DoseRuleIssue | null {
  if (!isDoseItemType(d.itemType)) return 'NOT_MEDICAL';
  if (d.itemType === 'VET_DRUG' && !d.activeIngredient?.trim()) return 'ACTIVE_MISSING';
  if (d.concentration && !dosePositive(d.concentration)) return 'CONC_INVALID';
  if (
    !(DOSE_SPECIES as readonly string[]).includes(r.species) ||
    !(DOSE_ROUTES as readonly string[]).includes(r.route) ||
    !r.indication.trim() ||
    !dosePositive(r.dose) ||
    !(DOSE_UNITS as readonly string[]).includes(r.unit) ||
    !(DOSE_BASES as readonly string[]).includes(r.basis) ||
    !r.source.trim()
  ) {
    return 'INCOMPLETE';
  }
  if (r.frequency.trim()) {
    const f = doseNumber(r.frequency);
    if (f === null || f <= 0 || !Number.isInteger(f)) return 'FREQUENCY_INVALID';
  }
  if (r.days.trim() && !dosePositive(r.days)) return 'DAYS_INVALID';
  const water = isWaterUnit(r.unit);
  const feed = isFeedUnit(r.unit);
  if (
    (water && r.route !== 'WATER') ||
    (feed && r.route !== 'FEED') ||
    (!water && !feed && (r.route === 'WATER' || r.route === 'FEED') && r.basis !== 'PER_DAY')
  ) {
    return 'ROUTE_UNIT_MISMATCH';
  }
  if ((water || feed) && r.basis !== 'PER_DAY') return 'BASIS_PER_DAY';
  if (
    needsConcentration(r.unit) &&
    (!dosePositive(d.concentration) || !d.concUnit?.startsWith(`${r.unit.split('/')[0]}/`))
  ) {
    return 'CONC_REQUIRED';
  }
  return null;
}

/** A rule offered by the calculator: reviewed, valid, and (individually) not via water / feed. */
export function doseRuleUsable(r: DoseRule, d: DoseProfile, mode: DoseMode): boolean {
  if (!r.reviewed || validateDoseRule(r, d) !== null) return false;
  return mode === 'GROUP' || (r.route !== 'WATER' && r.route !== 'FEED');
}

/** `doseCompute8` — throws {@link DoseInputError} on missing / impossible inputs. */
export function computeDose(
  d: DoseProfile,
  r: DoseRule,
  v: DoseInputs,
  mode: DoseMode,
): DoseResult {
  const group = mode === 'GROUP';
  const n = group ? doseNumber(v.count) : 1;
  const viaWater = r.route === 'WATER';
  const viaFeed = r.route === 'FEED';
  const unit = r.unit;
  const basis = r.basis as DoseBasis;
  const rate = doseNumber(r.dose) ?? NaN;
  if (group && (n === null || n <= 0 || !Number.isSafeInteger(n))) {
    throw new DoseInputError('COUNT_INVALID');
  }
  if ((viaWater || viaFeed) && !group) throw new DoseInputError('GROUP_ONLY');
  if (viaWater && !dosePositive(v.water)) throw new DoseInputError('WATER_REQUIRED');
  if (viaFeed && !dosePositive(v.feed)) throw new DoseInputError('FEED_REQUIRED');
  const byWeight = doseUnitByWeight(unit);
  if (byWeight && !dosePositive(v.weight)) throw new DoseInputError('WEIGHT_REQUIRED');
  const water = doseNumber(v.water) ?? NaN;
  const feed = doseNumber(v.feed) ?? NaN;
  const w = doseNumber(v.weight) ?? NaN;

  let amount: number;
  let output: DoseOutputUnit | undefined;
  let individual: number | null = null;
  if (isWaterUnit(unit) || isFeedUnit(unit)) {
    amount = rate * (isWaterUnit(unit) ? water : feed);
    output = unit.startsWith('ml/') ? 'ml' : 'g';
  } else {
    let a = (rate * (byWeight ? w : 1)) / (unit === 'ml/10kg' ? 10 : 1);
    if (needsConcentration(unit)) {
      a /= doseNumber(d.concentration) ?? NaN;
      const den = d.concUnit?.split('/')[1];
      output = den === 'ml' ? 'ml' : den === 'g' ? 'g' : den === 'tablet' ? 'tablet' : undefined;
    } else {
      output = unit.startsWith('ml/')
        ? 'ml'
        : unit.startsWith('g/')
          ? 'g'
          : unit.startsWith('tablet/')
            ? 'tablet'
            : 'dose';
    }
    individual = a;
    amount = a * (n ?? 1);
  }
  if (!Number.isFinite(amount) || amount <= 0 || !output) throw new DoseInputError('CALC_FAILED');

  const frequency = r.frequency.trim() ? doseNumber(r.frequency) : null;
  const days = r.days.trim() ? doseNumber(r.days) : null;
  const daily = basis === 'PER_DAY' ? amount : frequency ? amount * frequency : null;
  const perDose = basis === 'PER_DOSE' ? amount : frequency ? amount / frequency : null;
  const course = daily && days ? daily * days : null;
  const mix = viaWater ? amount / water : viaFeed ? amount / feed : null;
  if (
    [daily, perDose, course, mix, individual].some(
      (x) => x !== null && (!Number.isFinite(x) || x <= 0),
    )
  ) {
    throw new DoseInputError('OUT_OF_RANGE');
  }
  return {
    amount,
    output,
    individual,
    group,
    basis,
    daily,
    perDose,
    course,
    mix,
    mixUnit: viaWater ? 'L' : viaFeed ? 'kg' : null,
    viaWater,
    viaFeed,
  };
}

/** `doseDilResult8` — C1·V1 = C2·V2; null when the inputs are not three positives or C2 > C1. */
export function computeDilution(
  c1: unknown,
  c2: unknown,
  v2: unknown,
): { stock: number; diluent: number; final: number } | 'INVALID' | 'CANNOT_CONCENTRATE' {
  const a = doseNumber(c1);
  const b = doseNumber(c2);
  const v = doseNumber(v2);
  if (!a || !b || !v || a <= 0 || b <= 0 || v <= 0) return 'INVALID';
  const x = (b / a) * v;
  if (b > a || !Number.isFinite(x) || x <= 0) return 'CANNOT_CONCENTRATE';
  return { stock: x, diluent: Math.max(0, v - x), final: v };
}

/** A blank regimen (`doseBlank8`). */
export function blankDoseRule(): DoseRule {
  return {
    species: '',
    route: '',
    indication: '',
    dose: '',
    unit: '',
    basis: '',
    frequency: '',
    days: '',
    source: '',
    warnings: '',
    withdrawMeat: '',
    withdrawMilk: '',
    withdrawEgg: '',
    reviewed: false,
  };
}
