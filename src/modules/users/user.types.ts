/**
 * `PENDING_VERIFICATION` — a self-registered account whose email has not been
 * confirmed yet (`EmailVerificationService`). It is NOT usable for normal
 * application access: `AuthService.login()` refuses it (403
 * `EMAIL_VERIFICATION_REQUIRED`, no tokens issued) and the default
 * `authenticate` middleware blocks it on every route except the small,
 * explicit self-service allowlist (`createAuthenticate({ allowPending: true
 * })`) a freshly-registered user needs to finish registering — see
 * `authenticate.middleware.ts`. Accounts never reach this state any other way
 * (admin-created users and dev-seed personas are always inserted `ACTIVE`).
 */
export const USER_STATUSES = [
  'ACTIVE',
  'PENDING_VERIFICATION',
  'SUSPENDED',
  'DEACTIVATED',
] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const VETERINARIAN_STATUSES = ['NOT_APPLIED', 'PENDING', 'APPROVED', 'REJECTED'] as const;
export type VeterinarianStatus = (typeof VETERINARIAN_STATUSES)[number];

export const TRADER_STATUSES = [
  'NOT_REGISTERED',
  'PENDING',
  'APPROVED',
  'REJECTED',
  'SUSPENDED',
] as const;
export type TraderStatus = (typeof TRADER_STATUSES)[number];

/** Which self-registration path created the account — see migration `20261023010000_user_registration_type`. */
export const REGISTRATION_TYPES = ['PET_OWNER', 'VETERINARIAN'] as const;
export type RegistrationType = (typeof REGISTRATION_TYPES)[number];

/**
 * Admin user-management audiences, derived from the existing model (no extra
 * column):
 * - `VETERINARIAN` — registered as a veterinarian (`registration_type`), OR has
 *   a pending/approved veterinarian application, OR holds the VETERINARIAN role.
 * - `PET_OWNER` — holds the PET_OWNER role and is none of the above, and is
 *   not platform staff (ADMIN / MODERATOR).
 * The two never overlap.
 */
export const ACCOUNT_TYPES = ['PET_OWNER', 'VETERINARIAN'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const GENDERS = ['MALE', 'FEMALE'] as const;
export type Gender = (typeof GENDERS)[number];

/** Full user aggregate, including the password hash. Never leaves the service layer. */
export interface User {
  id: string;
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  gender: Gender | null;
  /** ISO 3166-1 alpha-2, uppercase. */
  country: string | null;
  /** Governorate / state / province within `country` (free text; Iraq validated against a list). */
  governorate: string | null;
  /** Optional veterinarian specialization ("التخصص"). */
  specialization: string | null;
  /** Self-written "نبذة عني" (≤ 1000 chars), or `null`. */
  bio: string | null;
  /** WhatsApp contact number shown on the profile page, or `null`. */
  whatsapp: string | null;
  /** Object-storage key of the avatar image, or `null`. */
  avatarKey: string | null;
  status: UserStatus;
  veterinarianStatus: VeterinarianStatus;
  traderStatus: TraderStatus;
  registrationType: RegistrationType;
  /** Last time the password hash was replaced; access tokens issued earlier are rejected. */
  passwordChangedAt: Date | null;
  /** Permanent public ID ("ID: …" + QR) a clinic / office uses to find the account. */
  publicCode: string;
  createdAt: Date;
  updatedAt: Date;
}

/** Client-safe user shape. No password hash. */
export interface PublicUser {
  id: string;
  email: string;
  firstName: string;
  lastName: string;
  phone: string | null;
  gender: Gender | null;
  country: string | null;
  governorate: string | null;
  specialization: string | null;
  bio: string | null;
  whatsapp: string | null;
  /**
   * Client-usable avatar URL — the public CDN URL when the bucket is public,
   * else a short-lived signed GET URL. The raw R2 key (`User.avatarKey`) is
   * deliberately NOT exposed: storage keys never leave the server.
   */
  avatarUrl: string | null;
  status: UserStatus;
  veterinarianStatus: VeterinarianStatus;
  traderStatus: TraderStatus;
  registrationType: RegistrationType;
  /** The user's own public ID (self / admin responses only — never the public directory). */
  publicCode: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Minimal directory projection any authenticated user may read for a given user
 * id (`GET /users/:id`). Deliberately name-only — no email, phone, account
 * status, roles or timestamps — so it is safe to expose for resolving the
 * authorship / actor UUIDs that other DTOs already carry (medical-record
 * `recordedByUserId`, poultry / product `createdByUserId`, publication
 * `reviewedByUserId`, ownership `transferredBy`, …) and for member / supervisor
 * pickers. Matches the `{ id, firstName, lastName }` shape the organization
 * membership and animal-ownership DTOs already return via a `users` join.
 */
export interface UserSummary {
  id: string;
  firstName: string;
  lastName: string;
  veterinarianStatus: VeterinarianStatus;
  traderStatus: TraderStatus;
  /** Veterinarian specialization, when set — public professional info, not contact data. */
  specialization: string | null;
  /** Same resolution rule as {@link PublicUser.avatarUrl}; never the raw key. */
  avatarUrl: string | null;
}

export interface CreateUserData {
  email: string;
  passwordHash: string;
  firstName: string;
  lastName: string;
  phone?: string | null;
  gender?: Gender | null;
  country?: string | null;
  governorate?: string | null;
  specialization?: string | null;
  /**
   * Defaults to the DB column default (`ACTIVE`) when omitted — every caller
   * except `AuthService.register()` (which explicitly passes
   * `PENDING_VERIFICATION`) relies on that default.
   */
  status?: UserStatus;
  /** Defaults to the column default (`PET_OWNER`). */
  registrationType?: RegistrationType;
}

export interface UpdateUserData {
  /** Admin-only (`PATCH /admin/users/:id`); already normalised to lowercase. */
  email?: string;
  firstName?: string;
  lastName?: string;
  phone?: string | null;
  gender?: Gender | null;
  country?: string | null;
  governorate?: string | null;
  specialization?: string | null;
  bio?: string | null;
  whatsapp?: string | null;
  avatarKey?: string | null;
  status?: UserStatus;
  veterinarianStatus?: VeterinarianStatus;
  traderStatus?: TraderStatus;
  passwordHash?: string;
}

export interface ListUsersFilter {
  page: number;
  pageSize: number;
  status?: UserStatus;
  veterinarianStatus?: VeterinarianStatus;
  search?: string;
  /** Narrow to users holding this global role key (e.g. `'ADMIN'`, `'MODERATOR'`). */
  role?: string;
  /**
   * Narrow to one account audience (see `ACCOUNT_TYPES`). Unlike `role`, this
   * is the admin "Pet Owners" / "Veterinarians" split: every self-registered
   * user holds the PET_OWNER role (veterinarians included), so a raw role
   * filter cannot separate the two.
   */
  accountType?: AccountType;
}

/** Raw `users` table row (snake_case). */
export interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  gender: string | null;
  country: string | null;
  governorate: string | null;
  specialization: string | null;
  bio?: string | null;
  whatsapp?: string | null;
  avatar_key: string | null;
  status: string;
  veterinarian_status: string;
  trader_status: string;
  registration_type: string;
  password_changed_at?: Date | null;
  public_code: string;
  created_at: Date;
  updated_at: Date;
}

/**
 * The placeholder account that RETAINED records are re-attributed to when a
 * user is permanently deleted (pets + their clinic medical history, store
 * orders, clinic appointments, syndicate announcements). It can never sign in
 * (DEACTIVATED, unusable password hash, `.invalid` e-mail), is hidden from the
 * admin user list, and can never itself be deleted. Created lazily on first
 * use so a fresh / truncated database needs no seed.
 */
export const DELETED_USER_ID = '00000000-0000-4000-8000-00000000d31e';
