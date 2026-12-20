/**
 * Admin-controlled visibility switches, stored per stable key in
 * `section_visibility_settings` — each key is independent:
 *  - VETERINARY_SYNDICATE_SECTION_ENABLED — the syndicate card on the Sections
 *    page ("كل الأقسام"); switch on the admin syndicate list.
 *  - VETERINARY_SYNDICATE_HOME_ENABLED — the pinned-syndicates block on the
 *    veterinarian Home screen; switch on "صور أقسام الصفحة الرئيسية".
 * Both are presentation only: syndicate features and data are untouched.
 *
 * a key with no row uses its default here. Adding a switch = a new key here +
 * a CHECK-widening migration.
 */
export const SECTION_VISIBILITY_KEYS = [
  'VETERINARY_SYNDICATE_SECTION_ENABLED',
  'VETERINARY_SYNDICATE_HOME_ENABLED',
] as const;
export type SectionVisibilityKey = (typeof SECTION_VISIBILITY_KEYS)[number];

/**
 * Default when no admin has saved a value. The syndicate section has always
 * been shown, so it defaults to enabled — existing installations see no change
 * until an admin turns it off, and new environments start the same way.
 */
export const SECTION_VISIBILITY_DEFAULTS: Record<SectionVisibilityKey, boolean> = {
  VETERINARY_SYNDICATE_SECTION_ENABLED: true,
  VETERINARY_SYNDICATE_HOME_ENABLED: true,
};

/** API field ↔ stored key. */
export const SECTION_VISIBILITY_FIELDS = {
  veterinarySyndicateSectionEnabled: 'VETERINARY_SYNDICATE_SECTION_ENABLED',
  veterinarySyndicateHomeEnabled: 'VETERINARY_SYNDICATE_HOME_ENABLED',
} as const satisfies Record<string, SectionVisibilityKey>;
export type SectionVisibilityField = keyof typeof SECTION_VISIBILITY_FIELDS;

export type SectionVisibilityView = Record<SectionVisibilityField, boolean>;
