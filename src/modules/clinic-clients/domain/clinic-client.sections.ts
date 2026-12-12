import {
  CLINIC_CLIENT_SECTION_KEYS,
  LOCKED_SECTIONS,
  MAX_QUICK_SECTIONS,
  OWNER_ONLY_SECTIONS,
  UNAVAILABLE_SECTIONS,
  type ClinicClientKind,
  type ClinicClientSectionKey,
} from './clinic-client.constants.js';

/**
 * One section of a breeder / field profile.
 *  - `active` — shown at all (hiding never deletes records);
 *  - `quick`  — one of the ≤4 shortcuts on the collapsed card;
 *  - `shared` — visible in the client's own viewer.
 * The array order is the display order.
 */
export interface SectionSetting {
  key: ClinicClientSectionKey;
  active: boolean;
  quick: boolean;
  shared: boolean;
}

const KEY_SET: ReadonlySet<string> = new Set(CLINIC_CLIENT_SECTION_KEYS);

/** Design defaults: everything active, the first four are shortcuts, shared unless locked. */
export function defaultSections(kind: ClinicClientKind): SectionSetting[] {
  const available = CLINIC_CLIENT_SECTION_KEYS.filter((k) => !UNAVAILABLE_SECTIONS[kind].has(k));
  const firstQuick = available
    .filter((k) => !OWNER_ONLY_SECTIONS.has(k))
    .slice(0, MAX_QUICK_SECTIONS);
  return CLINIC_CLIENT_SECTION_KEYS.map((key) => ({
    key,
    active: !UNAVAILABLE_SECTIONS[kind].has(key),
    quick: firstQuick.includes(key),
    shared: !LOCKED_SECTIONS[kind].has(key) && !UNAVAILABLE_SECTIONS[kind].has(key),
  }));
}

/**
 * The single normalizer for every stored or submitted layout: unknown keys and
 * duplicates are dropped, missing catalogue keys appended with their defaults,
 * locks forced off, viewer-only sections always active / never shortcuts, an
 * inactive section is never a shortcut and at most 4 shortcuts survive (first
 * in order wins). Never trusts the client — and is re-applied on read, so an
 * old stored layout can never widen what a client sees.
 */
export function normalizeSections(kind: ClinicClientKind, input: unknown): SectionSetting[] {
  const defaults = defaultSections(kind);
  const seen = new Set<string>();
  const out: SectionSetting[] = [];
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      const r = raw as Record<string, unknown>;
      if (typeof r.key !== 'string' || !KEY_SET.has(r.key) || seen.has(r.key)) continue;
      seen.add(r.key);
      out.push({
        key: r.key as ClinicClientSectionKey,
        active: r.active !== false,
        quick: r.quick === true,
        shared: r.shared === true,
      });
    }
  }
  for (const d of defaults) if (!seen.has(d.key)) out.push({ ...d });

  let quickCount = 0;
  for (const s of out) {
    if (LOCKED_SECTIONS[kind].has(s.key)) s.shared = false;
    if (UNAVAILABLE_SECTIONS[kind].has(s.key)) {
      s.active = false;
      s.shared = false;
    }
    if (OWNER_ONLY_SECTIONS.has(s.key)) {
      s.active = true;
      s.quick = false;
    }
    if (!s.active) s.quick = false;
    if (s.quick) {
      if (quickCount >= MAX_QUICK_SECTIONS) s.quick = false;
      else quickCount += 1;
    }
  }
  return out;
}

/** What the client's viewer may show: active + shared + not locked (locks re-checked). */
export function viewerSections(
  kind: ClinicClientKind,
  sections: SectionSetting[],
): SectionSetting[] {
  return normalizeSections(kind, sections).filter(
    (s) => s.active && s.shared && !LOCKED_SECTIONS[kind].has(s.key),
  );
}

/** May the client's viewer read section `key` of this relationship? (server gate for later data routes) */
export function isSectionVisibleToClient(
  kind: ClinicClientKind,
  sections: SectionSetting[],
  key: ClinicClientSectionKey,
): boolean {
  return viewerSections(kind, sections).some((s) => s.key === key);
}
