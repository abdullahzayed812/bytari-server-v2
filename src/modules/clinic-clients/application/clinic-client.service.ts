import type { Knex } from 'knex';
import type { Logger } from 'pino';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
} from '../../../shared/errors/app-error.js';
import { ErrorCode } from '../../../shared/errors/error-codes.js';
import type { EventBus } from '../../../shared/events/index.js';
import { buildObjectKey, StoragePrefix, type ObjectStorage } from '../../../infra/storage/index.js';
import { deleteReplacedObjects } from '../../../shared/storage/replaced-objects.js';
import { AuditAction, AuditEntityType, type AuditContext } from '../../audit/audit.types.js';
import type { AuditService } from '../../audit/audit.service.js';
import type { MembershipRepository } from '../../organizations/infrastructure/membership.repository.js';
import type { OrganizationRepository } from '../../organizations/infrastructure/organization.repository.js';
import {
  ClinicClientAuditAction,
  ClinicClientAuditEntity,
  ClinicClientEvent,
  PERSON_KINDS,
  type ClinicClientKind,
  type OfficeCustomerType,
  type SectionSettingsScope,
} from '../domain/clinic-client.constants.js';
import {
  defaultSections,
  normalizeSections,
  viewerSections,
  type SectionSetting,
} from '../domain/clinic-client.sections.js';
import type {
  ClientRelationDTO,
  ClinicClient,
  ClinicClientDTO,
  ClinicClientListFilter,
  CreateBreederInput,
  CreateCustomerInput,
  UpdateClinicClientInput,
} from '../domain/clinic-client.types.js';
import type {
  AccountCandidate,
  ClinicClientPatch,
  ClinicClientRepository,
} from '../infrastructure/clinic-client.repository.js';

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: string }).code === '23505';
}

/** A concurrent duplicate request lost the race on the (clinic, account|farm) unique index. */
function duplicateConflict(err: unknown): never {
  if (isUniqueViolation(err)) {
    throw new ConflictError('This relationship already exists', {
      code: ErrorCode.CLINIC_CLIENT_ALREADY_EXISTS,
    });
  }
  throw err;
}

export interface ClinicClientActor {
  actorUserId: string;
  context?: AuditContext;
}

const ALLOWED_IMAGE_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_UPLOAD_URL_TTL_SECONDS = 600;
const READ_URL_TTL_SECONDS = 3600;

/** QR payload of a field's "عيادات الحقل" card (mobile `fieldQr.ts`). */
export const FIELD_QR_PREFIX = 'bytari-field:';

/**
 * Normalize a typed / scanned field ID: the `bytari-field:` QR payload or the
 * bare code, with an optional "ID:" label, any case, spaces / dashes ignored.
 */
export function normalizeFarmCode(raw: string): string {
  let v = raw.trim();
  if (v.toLowerCase().startsWith(FIELD_QR_PREFIX)) v = v.slice(FIELD_QR_PREFIX.length);
  return v
    .replace(/^id\s*:?\s*/i, '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
}

/**
 * Why a breeder / customer / field lookup matched nothing — so the screen can
 * say something accurate instead of a generic "not found":
 *  - NOT_FOUND     — no such ID / email / phone (or an ambiguous phone).
 *  - NOT_ELIGIBLE  — the account is this organization's owner or member.
 *  - NOT_ACTIVE    — the farm exists but is not active (pending / suspended).
 *  - WRONG_KIND    — the ID belongs to something else (`kind`): an animal, an
 *                    account, a field, or the farm's STAFF join code.
 */
export type LookupMissReason = 'NOT_FOUND' | 'NOT_ELIGIBLE' | 'NOT_ACTIVE' | 'WRONG_KIND';
export type LookupCodeKind = 'pet' | 'account' | 'field' | 'farmJoin';
export interface LookupMiss {
  reason: LookupMissReason;
  kind?: LookupCodeKind;
}

/** The user public ID alphabet / length (`users.public_code`, DB CHECK). */
const USER_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{7}$/;
/** QR payload of a user's own ID card (mobile `userQr.ts`). */
export const USER_QR_PREFIX = 'bytari-user:';

/**
 * A typed or scanned user public ID, normalized — or null when `raw` is not
 * one (an email / phone then). Accepts `bytari-user:<ID>`, "ID: <ID>", any
 * case, spaces / dashes. Phones never match: they are longer than 7 digits.
 */
export function parseUserPublicCode(raw: string): string | null {
  let v = raw.trim();
  if (v.toLowerCase().startsWith(USER_QR_PREFIX)) v = v.slice(USER_QR_PREFIX.length);
  v = v
    .replace(/^id\s*:?\s*/i, '')
    .toUpperCase()
    .replace(/[\s-]/g, '');
  return USER_CODE_RE.test(v) ? v : null;
}

/**
 * Phone forms an account may be stored under (E.164) for a typed number:
 * "0770 123 4567" → +9647701234567; "+964…" / "00964…" / "964…" as given.
 */
export function phoneCandidates(raw: string): string[] {
  const digits = raw.replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c))).replace(/\D/g, '');
  if (digits.length < 7) return [];
  const out = new Set<string>();
  if (digits.startsWith('00')) out.add(`+${digits.slice(2)}`);
  else if (digits.startsWith('0')) out.add(`+964${digits.slice(1)}`);
  else out.add(`+${digits}`);
  return [...out];
}

/** A phone's subscriber digits ("0770…", "+964770…", "00964770…" → "770…"), for duplicate checks. */
export function localPhoneDigits(raw: string): string {
  return raw
    .replace(/[٠-٩]/g, (c) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(c)))
    .replace(/\D/g, '')
    .replace(/^(00964|964|0)/, '');
}

/**
 * The patch that makes a relationship LINKED now — linking needs no acceptance.
 * A RE-link (it was linked before) starts a new shared history, so the client
 * never sees what was shared during an earlier relationship.
 */
function linkNowPatch(c: Pick<ClinicClient, 'firstLinkedAt'>, now: Date): ClinicClientPatch {
  return c.firstLinkedAt
    ? {
        linkStatus: 'LINKED',
        linkRequestedAt: now,
        linkRespondedAt: now,
        leftAt: null,
        sharedHistoryFrom: now,
      }
    : {
        linkStatus: 'LINKED',
        linkRequestedAt: now,
        linkRespondedAt: now,
        leftAt: null,
        firstLinkedAt: now,
      };
}

/**
 * Clinic Dashboard V36 — the clinic's breeders ("المربون") and fields ("الحقول").
 *
 * Clinic side: the route chain has already resolved the URL clinic, verified
 * the caller's org permission and the clinic's operability; every read / write
 * here is additionally scoped to `organization_id = :organizationId`, so a
 * relationship of another clinic 404s.
 *
 * Client side ("عياداتي" / "عيادات الحقل"): scoped to the caller's own account
 * (BREEDER: `linked_user_id`) or the farms the caller OWNS (FIELD). The DTO is
 * the clinic as the client sees it: shared, unlocked sections only — never the
 * internal note or another client's data. Anything else 404s.
 *
 * Linking takes effect immediately (→ LINKED) — the breeder / farm owner /
 * office customer does not approve it (V36 "إضافة مباشرة"). Legacy PENDING rows
 * (from before) can still be accepted / declined / cancelled. Leaving keeps the
 * row (history); a re-link never re-exposes what was shared before it
 * (`shared_history_from`).
 */
export class ClinicClientService {
  private readonly log: Logger;

  constructor(
    private readonly db: Knex,
    private readonly clients: ClinicClientRepository,
    private readonly organizations: OrganizationRepository,
    private readonly memberships: MembershipRepository,
    private readonly storage: ObjectStorage,
    private readonly audit: AuditService,
    private readonly events: EventBus,
    logger: Logger,
  ) {
    this.log = logger.child({ component: 'clinic-client-service' });
  }

  // =====================================================================
  // clinic side — reads
  // =====================================================================

  async list(
    organizationId: string,
    filter: ClinicClientListFilter,
  ): Promise<{ items: ClinicClientDTO[]; total: number }> {
    const { items, total } = await this.clients.list(organizationId, filter);
    return { items: await this.toClinicDTOs(organizationId, items), total };
  }

  async get(organizationId: string, clientId: string): Promise<ClinicClientDTO> {
    const client = await this.mustFind(organizationId, clientId);
    const [dto] = await this.toClinicDTOs(organizationId, [client]);
    if (!dto) throw new NotFoundError('Client not found');
    return dto;
  }

  async counts(organizationId: string): Promise<{
    breeders: number;
    fields: number;
    customers: number;
    linkedCustomers: number;
    archivedCustomers: number;
  }> {
    return this.clients.countActive(organizationId);
  }

  /**
   * Find the ONE account an exact email / phone belongs to (never a fuzzy
   * directory search) so the clinic can ask it to link. Returns the minimal
   * identity + whether this clinic already holds a relationship with it.
   */
  async lookupAccount(
    organizationId: string,
    query: string,
  ): Promise<{
    account: { id: string; name: string; publicCode: string } | null;
    existing: { id: string; linkStatus: string; archived: boolean } | null;
    miss?: LookupMiss;
  }> {
    const q = query.trim();
    // The user's public ID — typed ("ID: 4K7…", any case) or scanned from their
    // QR (`bytari-user:<ID>`) — else an exact email, else an exact phone. Never
    // a name: linking is immediate, so it must hit exactly one account.
    const code = parseUserPublicCode(q);
    const candidate: AccountCandidate | null = code
      ? await this.clients.findAccount({ publicCode: code })
      : q.includes('@')
        ? await this.clients.findAccount({ email: q.toLowerCase() })
        : await this.clients.findAccount({ phones: phoneCandidates(q) });
    if (!candidate) {
      // A field QR / ID or an animal ID typed into the account box.
      const other = await this.identifyOtherCode(q, 'account');
      return {
        account: null,
        existing: null,
        miss: other ? { reason: 'WRONG_KIND', kind: other } : { reason: 'NOT_FOUND' },
      };
    }
    if (!(await this.isEligibleAccount(organizationId, candidate.id))) {
      return { account: null, existing: null, miss: { reason: 'NOT_ELIGIBLE' } };
    }
    const existing = await this.clients.findByOrgAndUser(organizationId, candidate.id);
    return {
      account: { id: candidate.id, name: candidate.name, publicCode: candidate.publicCode },
      existing: existing
        ? { id: existing.id, linkStatus: existing.linkStatus, archived: !!existing.archivedAt }
        : null,
    };
  }

  /** Resolve a farm by its public ID (QR / typed) for the "add field" sheet. */
  async lookupFarm(
    organizationId: string,
    code: string,
  ): Promise<{
    farm: {
      id: string;
      name: string;
      publicCode: string;
      species: string | null;
    } | null;
    existing: { id: string; linkStatus: string; archived: boolean } | null;
    miss?: LookupMiss;
  }> {
    // Only what identifies the farm — its contact details reach the clinic after consent.
    const farm = await this.clients.findFarmByPublicCode(normalizeFarmCode(code));
    if (!farm) {
      // Most often the farm's STAFF join code (shown on the farm screen), or
      // an account / animal ID: say which, never resolve it to the field.
      const other = await this.identifyOtherCode(code, 'field');
      return {
        farm: null,
        existing: null,
        miss: other ? { reason: 'WRONG_KIND', kind: other } : { reason: 'NOT_FOUND' },
      };
    }
    if (farm.status !== 'ACTIVE') {
      return { farm: null, existing: null, miss: { reason: 'NOT_ACTIVE' } };
    }
    const existing = await this.clients.findByOrgAndFarm(organizationId, farm.id);
    return {
      farm: {
        id: farm.id,
        name: farm.name,
        publicCode: farm.publicCode,
        species: farm.species,
      },
      existing: existing
        ? { id: existing.id, linkStatus: existing.linkStatus, archived: !!existing.archivedAt }
        : null,
    };
  }

  // =====================================================================
  // clinic side — writes
  // =====================================================================

  /** Manual breeder — no account; can be linked later. */
  async createBreeder(
    organizationId: string,
    input: CreateBreederInput,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    const created = await this.db.transaction(async (tx) => {
      const client = await this.clients.insert(
        {
          organizationId,
          kind: 'BREEDER',
          displayName: input.displayName.trim(),
          phone: input.phone.trim(),
          address: input.address.trim(),
          animalTypes: input.animalTypes.trim(),
          clinicNote: input.clinicNote?.trim() || null,
          linkedUserId: null,
          farmOrganizationId: null,
          linkStatus: 'UNLINKED',
          linkRequestedAt: null,
          createdByUserId: actor.actorUserId,
        },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_CREATED, client, actor, {
        manual: true,
      });
      return client;
    });
    return this.get(organizationId, created.id);
  }

  /**
   * V47 "إضافة زبون بدون حساب" — an office's manual customer (a virtual
   * client): a persistent record usable at once, linkable to an account later.
   */
  async createCustomer(
    organizationId: string,
    input: CreateCustomerInput,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    // One file per person: a phone already on another customer of this office
    // (its own phone, or the linked account's) is refused unless the office
    // confirms a second person shares it (`allowDuplicatePhone`).
    const phone = input.phone?.trim() || null;
    if (phone && !input.allowDuplicatePhone) {
      const dup = await this.clients.findCustomerByPhone(
        organizationId,
        localPhoneDigits(phone),
        phoneCandidates(phone),
      );
      if (dup) {
        throw new ConflictError('A customer with this phone already exists', {
          code: ErrorCode.CLINIC_CLIENT_ALREADY_EXISTS,
          details: [
            {
              path: 'phone',
              message: dup.id,
              rule: dup.archived ? 'archivedPhone' : 'duplicatePhone',
            },
          ],
        });
      }
    }
    const created = await this.db.transaction(async (tx) => {
      const client = await this.clients.insert(
        {
          organizationId,
          kind: 'CUSTOMER',
          displayName: input.displayName.trim(),
          phone,
          address: input.address?.trim() || null,
          animalTypes: null,
          customerType: input.customerType,
          clinicNote: input.clinicNote?.trim() || null,
          linkedUserId: null,
          farmOrganizationId: null,
          linkStatus: 'UNLINKED',
          linkRequestedAt: null,
          createdByUserId: actor.actorUserId,
        },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_CREATED, client, actor, {
        manual: true,
      });
      return client;
    });
    return this.get(organizationId, created.id);
  }

  /**
   * Link an app account — either to an existing manual breeder (`clientId`)
   * or as a new breeder created from the account. LINKED right away; the
   * clinic shows up in the user's "عياداتي" immediately.
   */
  async requestBreederLink(
    organizationId: string,
    input: { userId: string; clientId?: string },
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    return this.requestPersonLink(organizationId, 'BREEDER', input, actor);
  }

  /** The office side of the same flow ("ربط بالتطبيق"); shows up in the user's "مكاتبي البيطرية". */
  async requestCustomerLink(
    organizationId: string,
    input: { userId: string; clientId?: string; customerType?: OfficeCustomerType },
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    return this.requestPersonLink(organizationId, 'CUSTOMER', input, actor);
  }

  /**
   * Linking a person's record to an account is an IDENTITY association only:
   * the same row (and so the same financial account, ledger and records)
   * gains a `linked_user_id`; nothing is copied, merged or re-created, so
   * the account, ledger and records stay with the same row. It takes effect
   * immediately (no acceptance step). The (organization, account) unique index
   * makes a second file for the same account impossible.
   */
  private async requestPersonLink(
    organizationId: string,
    kind: 'BREEDER' | 'CUSTOMER',
    input: { userId: string; clientId?: string; customerType?: OfficeCustomerType },
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    if (!(await this.isEligibleAccount(organizationId, input.userId))) {
      throw new BadRequestError('This account cannot be added as a breeder of this clinic', {
        code: ErrorCode.CLINIC_CLIENT_TARGET_INVALID,
      });
    }
    const users = await this.clients.findUsersByIds([input.userId]);
    const user = users.get(input.userId);
    if (!user || user.status !== 'ACTIVE') throw new NotFoundError('Account not found');

    const result = await this.db
      .transaction(async (tx) => {
        const existing = await this.clients.findByOrgAndUser(organizationId, input.userId, tx);
        if (existing && input.clientId && existing.id !== input.clientId) {
          throw new ConflictError('This account is already linked to another breeder file', {
            code: ErrorCode.CLINIC_CLIENT_ALREADY_EXISTS,
            details: [{ path: 'userId', message: existing.id, rule: 'existingClientId' }],
          });
        }
        if (existing && existing.kind !== kind) throw new NotFoundError('Client not found');
        if (existing) return this.reRequest(existing, actor, tx);

        if (input.clientId) {
          const target = await this.clients.findByIdForUpdate(input.clientId, tx);
          if (!target || target.organizationId !== organizationId || target.kind !== kind) {
            throw new NotFoundError('Client not found');
          }
          this.assertNotArchived(target);
          if (target.linkStatus !== 'UNLINKED') {
            throw new ConflictError('This breeder file is already linked or awaiting a response', {
              code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
            });
          }
          const updated = await this.clients.update(
            target.id,
            { linkedUserId: input.userId, ...linkNowPatch(target, new Date()) },
            tx,
          );
          await this.recordAudit(
            tx,
            ClinicClientAuditAction.CLINIC_CLIENT_LINK_REQUESTED,
            updated,
            actor,
            {
              userId: input.userId,
              immediate: true,
            },
          );
          return { client: updated, notify: true };
        }

        // A new breeder created from the account: only the name is copied — the
        // account's phone is shown live while the link stands.
        const now = new Date();
        const client = await this.clients.insert(
          {
            organizationId,
            kind,
            displayName: user.name,
            phone: null,
            address: null,
            animalTypes: null,
            // The office picks the type when adding a registered customer ("نوع الزبون").
            customerType: kind === 'CUSTOMER' ? (input.customerType ?? 'OTHER') : null,
            clinicNote: null,
            linkedUserId: input.userId,
            farmOrganizationId: null,
            linkStatus: 'LINKED',
            linkRequestedAt: now,
            linkRespondedAt: now,
            firstLinkedAt: now,
            createdByUserId: actor.actorUserId,
          },
          tx,
        );
        await this.recordAudit(
          tx,
          ClinicClientAuditAction.CLINIC_CLIENT_LINK_REQUESTED,
          client,
          actor,
          {
            userId: input.userId,
            created: true,
            immediate: true,
          },
        );
        return { client, notify: true };
      })
      .catch(duplicateConflict);

    if (result.notify)
      this.publishLink(ClinicClientEvent.LINK_REQUESTED, result.client, input.userId);
    return this.get(organizationId, result.client.id);
  }

  /** Add a field = link an existing, active farm (by its public ID); LINKED right away. */
  async requestFieldLink(
    organizationId: string,
    input: { farmCode: string; clinicNote?: string | null },
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    const farm = await this.clients.findFarmByPublicCode(normalizeFarmCode(input.farmCode));
    if (!farm || farm.status !== 'ACTIVE') throw new NotFoundError('Farm not found');
    if (farm.id === organizationId) {
      throw new BadRequestError('A clinic cannot add itself', {
        code: ErrorCode.CLINIC_CLIENT_TARGET_INVALID,
      });
    }

    const result = await this.db
      .transaction(async (tx) => {
        const existing = await this.clients.findByOrgAndFarm(organizationId, farm.id, tx);
        if (existing) return this.reRequest(existing, actor, tx);
        const now = new Date();
        const client = await this.clients.insert(
          {
            organizationId,
            kind: 'FIELD',
            displayName: farm.name,
            phone: null,
            address: null,
            animalTypes: null,
            clinicNote: input.clinicNote?.trim() || null,
            linkedUserId: null,
            farmOrganizationId: farm.id,
            linkStatus: 'LINKED',
            linkRequestedAt: now,
            linkRespondedAt: now,
            firstLinkedAt: now,
            createdByUserId: actor.actorUserId,
          },
          tx,
        );
        await this.recordAudit(
          tx,
          ClinicClientAuditAction.CLINIC_CLIENT_LINK_REQUESTED,
          client,
          actor,
          {
            farmOrganizationId: farm.id,
            created: true,
            immediate: true,
          },
        );
        return { client, notify: true };
      })
      .catch(duplicateConflict);

    if (result.notify) {
      this.publishLink(ClinicClientEvent.LINK_REQUESTED, result.client, farm.ownerUserId);
    }
    return this.get(organizationId, result.client.id);
  }

  /** The clinic withdraws a LEGACY request still awaiting an answer (new links are immediate). */
  async cancelLinkRequest(
    organizationId: string,
    clientId: string,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO | null> {
    const outcome = await this.db.transaction(async (tx) => {
      const c = await this.lockInOrg(organizationId, clientId, tx);
      if (c.linkStatus !== 'PENDING') {
        throw new ConflictError('There is no pending link request to cancel', {
          code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
        });
      }
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_LINK_CANCELLED, c, actor);
      // Back to where it was before the request.
      if (c.leftAt) {
        return this.clients.update(c.id, { linkStatus: 'LEFT', linkRequestedAt: null }, tx);
      }
      if (c.kind === 'FIELD') {
        // A field that was never linked has no history: the request simply disappears.
        await tx('clinic_clients').where({ id: c.id }).del();
        return null;
      }
      return this.clients.update(
        c.id,
        { linkStatus: 'UNLINKED', linkedUserId: null, linkRequestedAt: null },
        tx,
      );
    });
    return outcome ? this.get(organizationId, outcome.id) : null;
  }

  async update(
    organizationId: string,
    clientId: string,
    input: UpdateClinicClientInput,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    await this.db.transaction(async (tx) => {
      const c = await this.lockInOrg(organizationId, clientId, tx);
      this.assertNotArchived(c);
      const patch: ClinicClientPatch = {};
      if (input.clinicNote !== undefined) patch.clinicNote = input.clinicNote?.trim() || null;
      // A field's identity is the farm itself (read live) — only the clinic note is the clinic's.
      if (PERSON_KINDS.has(c.kind)) {
        // V47: a LINKED customer's name / type come from the account ("readonly").
        const identityLocked = c.kind === 'CUSTOMER' && c.linkStatus === 'LINKED';
        if (input.displayName !== undefined && !identityLocked) {
          patch.displayName = input.displayName.trim();
        }
        if (input.phone !== undefined) patch.phone = input.phone?.trim() || null;
        if (input.address !== undefined) patch.address = input.address?.trim() || null;
        if (c.kind === 'BREEDER' && input.animalTypes !== undefined) {
          patch.animalTypes = input.animalTypes?.trim() || null;
        }
        if (c.kind === 'CUSTOMER' && input.customerType !== undefined && !identityLocked) {
          patch.customerType = input.customerType;
        }
      }
      if (Object.keys(patch).length === 0) return;
      const updated = await this.clients.update(c.id, patch, tx);
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_UPDATED, updated, actor, {
        fields: Object.keys(patch),
      });
    });
    return this.get(organizationId, clientId);
  }

  /** Hide from new transactions; records, history and (later) debts are kept. */
  async archive(
    organizationId: string,
    clientId: string,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    const ended = await this.db.transaction(async (tx) => {
      const c = await this.lockInOrg(organizationId, clientId, tx);
      if (c.archivedAt) {
        throw new ConflictError('Already archived', { code: ErrorCode.CLINIC_CLIENT_ARCHIVED });
      }
      // An open invitation is withdrawn ("cancel-link"), not archived — otherwise the
      // other side could accept into an archived relationship.
      if (c.linkStatus === 'PENDING') {
        throw new ConflictError('Cancel the pending link request instead of archiving it', {
          code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
        });
      }
      const updated = await this.clients.update(
        c.id,
        {
          archivedAt: new Date(),
          archivedByUserId: actor.actorUserId,
          archiveReason: 'CLINIC',
          ...(c.fieldManageAllowed
            ? { fieldManageAllowed: false, fieldManageAllowedAt: null }
            : {}),
        },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_ARCHIVED, updated, actor);
      return this.endFieldManagement(tx, c, actor, 'clinic_archived');
    });
    this.publishMembershipsEnded(ended);
    return this.get(organizationId, clientId);
  }

  /**
   * Restore follows the archive reason: one the clinic archived comes back
   * directly; one the client left (or a refused field) needs a new link request.
   */
  async restore(
    organizationId: string,
    clientId: string,
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    await this.db.transaction(async (tx) => {
      const c = await this.lockInOrg(organizationId, clientId, tx);
      if (!c.archivedAt) {
        throw new ConflictError('Not archived', { code: ErrorCode.CLINIC_CLIENT_INVALID_STATE });
      }
      // The client ended (or refused) the relationship: only a new accepted request brings it back.
      if (c.archiveReason !== 'CLINIC' || c.linkStatus === 'LEFT' || c.linkStatus === 'DECLINED') {
        throw new ConflictError('The client ended this relationship — send a new link request', {
          code: ErrorCode.CLINIC_CLIENT_LEFT,
        });
      }
      const updated = await this.clients.update(
        c.id,
        { archivedAt: null, archivedByUserId: null, archiveReason: null },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_RESTORED, updated, actor);
    });
    return this.get(organizationId, clientId);
  }

  // --- section settings ------------------------------------------------

  async getDefaultSections(
    organizationId: string,
    kind: ClinicClientKind,
  ): Promise<SectionSetting[]> {
    return normalizeSections(kind, await this.clients.getDefaults(organizationId, kind));
  }

  /**
   * Save a section layout. Scope (design "تطبيق على"):
   *  - `one`       → this client only (`clientId` required);
   *  - `all`       → every existing client of the kind;
   *  - `future`    → the clinic default (new clients + clients without an override);
   *  - `allfuture` → both.
   * The layout is normalized server-side: locks can never be lifted.
   */
  async saveSections(
    organizationId: string,
    input: {
      kind: ClinicClientKind;
      clientId?: string;
      scope: SectionSettingsScope;
      sections: unknown;
    },
    actor: ClinicClientActor,
  ): Promise<SectionSetting[]> {
    const sections = normalizeSections(input.kind, input.sections);
    await this.db.transaction(async (tx) => {
      if (input.scope === 'one') {
        if (!input.clientId) throw new BadRequestError('clientId is required for scope "one"');
        const c = await this.lockInOrg(organizationId, input.clientId, tx);
        if (c.kind !== input.kind) throw new NotFoundError('Client not found');
        await this.clients.update(c.id, { sections }, tx);
      }
      if (input.scope === 'all' || input.scope === 'allfuture') {
        await this.clients.setSectionsForAll(organizationId, input.kind, sections, tx);
      }
      if (input.scope === 'future') {
        // "New cards only": existing cards that still follow the old default keep
        // it — snapshot it onto them before the default changes.
        const previous = normalizeSections(
          input.kind,
          await this.clients.getDefaults(organizationId, input.kind, tx),
        );
        await this.clients.snapshotDefaultsOnto(organizationId, input.kind, previous, tx);
      }
      if (input.scope === 'future' || input.scope === 'allfuture') {
        await this.clients.upsertDefaults(
          organizationId,
          input.kind,
          sections,
          actor.actorUserId,
          tx,
        );
      }
      await this.audit.record(
        {
          action: ClinicClientAuditAction.CLINIC_CLIENT_SECTIONS_UPDATED,
          entityType: ClinicClientAuditEntity.CLINIC_CLIENT,
          entityId: input.clientId ?? null,
          actorUserId: actor.actorUserId,
          metadata: { organizationId, kind: input.kind, scope: input.scope },
          context: actor.context,
        },
        tx,
      );
    });
    return sections;
  }

  // --- photo (manual breeders) -------------------------------------------

  async requestPhotoUpload(
    organizationId: string,
    clientId: string,
    input: { filename: string; mimeType: string; size: number },
  ): Promise<{
    storageKey: string;
    uploadUrl: string;
    method: 'PUT';
    headers: Record<string, string>;
    expiresInSeconds: number;
  }> {
    const c = await this.mustFind(organizationId, clientId);
    if (c.kind !== 'BREEDER') throw new BadRequestError('A field shows its farm photo');
    this.assertImage(input.mimeType, input.size);
    const storageKey = buildObjectKey(StoragePrefix.organizationFiles, input.filename);
    const uploadUrl = await this.storage.getSignedUrl(storageKey, {
      operation: 'put',
      expiresIn: IMAGE_UPLOAD_URL_TTL_SECONDS,
      contentType: input.mimeType,
    });
    return {
      storageKey,
      uploadUrl,
      method: 'PUT',
      headers: { 'Content-Type': input.mimeType },
      expiresInSeconds: IMAGE_UPLOAD_URL_TTL_SECONDS,
    };
  }

  async setPhoto(
    organizationId: string,
    clientId: string,
    input: { storageKey: string | null; mimeType?: string },
    actor: ClinicClientActor,
  ): Promise<ClinicClientDTO> {
    if (input.storageKey !== null) {
      if (!input.storageKey.startsWith(`${StoragePrefix.organizationFiles}/`)) {
        throw new BadRequestError('storage key does not belong to organization uploads', {
          code: ErrorCode.STORAGE_KEY_MISMATCH,
        });
      }
      const head = await this.storage.head(input.storageKey);
      if (!head) {
        throw new BadRequestError('no uploaded object exists at that storage key', {
          code: ErrorCode.STORAGE_OBJECT_MISSING,
        });
      }
      this.assertImage(head.contentType ?? input.mimeType ?? '', head.size);
    }
    let previous: string | null = null;
    await this.db.transaction(async (tx) => {
      const c = await this.lockInOrg(organizationId, clientId, tx);
      if (c.kind !== 'BREEDER') throw new BadRequestError('A field shows its farm photo');
      this.assertNotArchived(c);
      previous = c.photoKey;
      const updated = await this.clients.update(c.id, { photoKey: input.storageKey }, tx);
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_UPDATED, updated, actor, {
        fields: ['photo'],
      });
    });
    await deleteReplacedObjects(this.storage, this.log, [previous], [input.storageKey], {
      clinicClientId: clientId,
    });
    return this.get(organizationId, clientId);
  }

  // =====================================================================
  // client side — "عياداتي" (BREEDER) / "عيادات الحقل" (FIELD)
  // =====================================================================

  /**
   * The caller's relationships. BREEDER = their own account; FIELD = farms
   * they OWN (optionally one farm). Pending invitations, current and previous
   * clinics — the shape the viewer splits into its three areas.
   */
  async listMyRelations(
    userId: string,
    kind: ClinicClientKind,
    farmId?: string,
  ): Promise<ClientRelationDTO[]> {
    let rows: ClinicClient[];
    if (kind === 'BREEDER' || kind === 'CUSTOMER') {
      rows = await this.clients.listForUser(userId, kind);
    } else {
      const owned = await this.clients.findOwnedFarmIds(userId);
      const farmIds = farmId ? owned.filter((id) => id === farmId) : owned;
      if (farmId && farmIds.length === 0) throw new NotFoundError('Farm not found');
      rows = await this.clients.listForFarms(farmIds);
    }
    return this.toRelationDTOs(rows);
  }

  /** The caller's own farms + their public IDs — what a clinic types / scans to add the field. */
  async listMyFarms(
    userId: string,
  ): Promise<
    Array<{ id: string; name: string; publicCode: string; species: string | null; status: string }>
  > {
    const farms = await this.clients.listOwnedFarms(userId);
    return farms.map((f) => ({
      id: f.id,
      name: f.name,
      publicCode: f.publicCode,
      species: f.species,
      status: (f as { status?: string }).status ?? 'ACTIVE',
    }));
  }

  async getMyRelation(userId: string, relationId: string): Promise<ClientRelationDTO> {
    const c = await this.clients.findById(relationId);
    if (!c || !(await this.isClientSide(userId, c)) || c.linkStatus === 'DECLINED') {
      throw new NotFoundError('Clinic relationship not found');
    }
    const [dto] = await this.toRelationDTOs([c]);
    if (!dto) throw new NotFoundError('Clinic relationship not found');
    return dto;
  }

  async respond(
    userId: string,
    relationId: string,
    accept: boolean,
    actor: ClinicClientActor,
  ): Promise<ClientRelationDTO | null> {
    const { next: updated, changed } = await this.db.transaction(async (tx) => {
      const c = await this.clients.findByIdForUpdate(relationId, tx);
      if (!c || !(await this.isClientSide(userId, c))) {
        throw new NotFoundError('Clinic relationship not found');
      }
      // Links are immediate now: "accept" on an already linked, current
      // relationship (an older app version) is a no-op success.
      if (accept && c.linkStatus === 'LINKED' && !c.archivedAt) {
        return { next: c, changed: false };
      }
      if (c.linkStatus !== 'PENDING') {
        throw new ConflictError('There is no pending request to answer', {
          code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
        });
      }
      const clinic = await this.organizations.findById(c.organizationId);
      if (accept && (!clinic || clinic.status !== 'ACTIVE')) {
        throw new NotFoundError('Clinic relationship not found');
      }
      const now = new Date();
      let patch: ClinicClientPatch;
      if (accept) {
        // A RE-link (the relationship was linked before and then ended, or the
        // file is now linked to a different account) never re-exposes history:
        // the viewer only shows what is shared from this acceptance on.
        patch = c.firstLinkedAt
          ? { linkStatus: 'LINKED', linkRespondedAt: now, leftAt: null, sharedHistoryFrom: now }
          : { linkStatus: 'LINKED', linkRespondedAt: now, leftAt: null, firstLinkedAt: now };
      } else if (c.leftAt) {
        patch = {
          linkStatus: 'LEFT',
          linkRespondedAt: now,
          archivedAt: c.archivedAt ?? now,
          archiveReason: 'CLIENT_LEFT',
        };
      } else if (c.kind === 'FIELD') {
        patch = {
          linkStatus: 'DECLINED',
          linkRespondedAt: now,
          archivedAt: c.archivedAt ?? now,
          archiveReason: 'LINK_DECLINED',
        };
      } else {
        // A refused breeder link leaves the clinic's own contact, unlinked.
        patch = { linkStatus: 'UNLINKED', linkedUserId: null, linkRespondedAt: now };
      }
      const next = await this.clients.update(c.id, patch, tx);
      await this.recordAudit(
        tx,
        accept
          ? ClinicClientAuditAction.CLINIC_CLIENT_LINK_ACCEPTED
          : ClinicClientAuditAction.CLINIC_CLIENT_LINK_DECLINED,
        next,
        actor,
      );
      return { next, changed: true };
    });
    if (changed) {
      await this.publishToClinic(
        accept ? ClinicClientEvent.LINK_ACCEPTED : ClinicClientEvent.LINK_DECLINED,
        updated,
        userId,
      );
    }
    if (!accept) return null;
    const [dto] = await this.toRelationDTOs([updated]);
    return dto ?? null;
  }

  /** "مغادرة العيادة" — history, receipts and debts stay; a later re-link starts a new shared history. */
  async leave(
    userId: string,
    relationId: string,
    actor: ClinicClientActor,
  ): Promise<ClientRelationDTO> {
    const updated = await this.db.transaction(async (tx) => {
      const c = await this.clients.findByIdForUpdate(relationId, tx);
      if (!c || !(await this.isClientSide(userId, c))) {
        throw new NotFoundError('Clinic relationship not found');
      }
      if (c.linkStatus !== 'LINKED') {
        throw new ConflictError('Only a linked clinic can be left', {
          code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
        });
      }
      const now = new Date();
      const next = await this.clients.update(
        c.id,
        {
          linkStatus: 'LEFT',
          leftAt: now,
          // The client's decision wins over an earlier clinic archive: the clinic
          // cannot "restore" it, only link it again (a fresh shared history).
          archivedAt: c.archivedAt ?? now,
          archiveReason: 'CLIENT_LEFT',
          ...(c.fieldManageAllowed
            ? { fieldManageAllowed: false, fieldManageAllowedAt: null }
            : {}),
        },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_LEFT, next, actor);
      return { next, ended: await this.endFieldManagement(tx, c, actor, 'client_left') };
    });
    this.publishMembershipsEnded(updated.ended);
    await this.publishToClinic(ClinicClientEvent.LEFT, updated.next, userId);
    const [dto] = await this.toRelationDTOs([updated.next]);
    if (!dto) throw new NotFoundError('Clinic relationship not found');
    return dto;
  }

  // =====================================================================
  // "إدارة الحقل" — the farm owner lets a linked clinic manage the field
  // =====================================================================

  /** The switch is effective only on a current, linked FIELD relationship. */
  private fieldManageOpen(c: ClinicClient): boolean {
    return c.kind === 'FIELD' && c.linkStatus === 'LINKED' && !c.archivedAt && c.fieldManageAllowed;
  }

  /**
   * The farm owner's switch on one of their field's clinics. Withdrawing it
   * ends (LEFT) every farm membership a vet of that clinic gained through it;
   * memberships from the join code are never touched.
   */
  async setFieldManageAllowed(
    userId: string,
    relationId: string,
    allowed: boolean,
    actor: ClinicClientActor,
  ): Promise<ClientRelationDTO> {
    const { next, changed, ended } = await this.db.transaction(async (tx) => {
      const c = await this.clients.findByIdForUpdate(relationId, tx);
      if (!c || c.kind !== 'FIELD' || !(await this.isClientSide(userId, c))) {
        throw new NotFoundError('Clinic relationship not found');
      }
      if (c.linkStatus !== 'LINKED' || c.archivedAt) {
        throw new ConflictError('Only a current, linked clinic can manage the field', {
          code: ErrorCode.CLINIC_CLIENT_INVALID_STATE,
        });
      }
      if (c.fieldManageAllowed === allowed) return { next: c, changed: false, ended: [] };
      const updated = await this.clients.update(
        c.id,
        { fieldManageAllowed: allowed, fieldManageAllowedAt: allowed ? new Date() : null },
        tx,
      );
      await this.recordAudit(tx, ClinicClientAuditAction.CLINIC_CLIENT_UPDATED, updated, actor, {
        fieldManageAllowed: allowed,
      });
      const endedRows = allowed ? [] : await this.endFieldManagement(tx, c, actor, 'revoked');
      return { next: updated, changed: true, ended: endedRows };
    });
    if (changed) {
      this.publishMembershipsEnded(ended);
      const org = await this.organizations.findById(next.organizationId);
      this.events.publish(ClinicClientEvent.FIELD_MANAGE_CHANGED, {
        relationId: next.id,
        organizationId: next.organizationId,
        ownerUserId: org?.ownerUserId ?? null,
        farmOrganizationId: next.farmOrganizationId,
        allowed,
        actorUserId: userId,
      });
    }
    const [dto] = await this.toRelationDTOs([next]);
    if (!dto) throw new NotFoundError('Clinic relationship not found');
    return dto;
  }

  /**
   * "إدارة الحقل" on the clinic side: the farm to join and a guard the join
   * transaction runs under a row lock, so a switch withdrawn in between wins.
   */
  async fieldManageTarget(
    organizationId: string,
    clientId: string,
  ): Promise<{
    farmOrganizationId: string;
    species: string | null;
    guard: (tx: Knex.Transaction) => Promise<void>;
  }> {
    const c = await this.mustFind(organizationId, clientId);
    const check = (x: ClinicClient): string => {
      if (x.kind !== 'FIELD' || !x.farmOrganizationId) throw new NotFoundError('Client not found');
      if (x.archivedAt) {
        throw new ConflictError('This field is archived — restore it first', {
          code: ErrorCode.CLINIC_CLIENT_ARCHIVED,
        });
      }
      if (!this.fieldManageOpen(x)) {
        throw new ForbiddenError('The farm owner has not allowed this clinic to manage the field', {
          code: ErrorCode.CLINIC_FIELD_MANAGE_NOT_ALLOWED,
        });
      }
      return x.farmOrganizationId;
    };
    const farmOrganizationId = check(c);
    const farms = await this.clients.findFarmsByIds([farmOrganizationId]);
    return {
      farmOrganizationId,
      species: farms.get(farmOrganizationId)?.species ?? null,
      guard: async (tx) => {
        const locked = await this.lockInOrg(organizationId, clientId, tx);
        if (check(locked) !== farmOrganizationId) throw new NotFoundError('Client not found');
      },
    };
  }

  /** End (LEFT) the farm memberships that came through this clinic relationship. */
  private async endFieldManagement(
    tx: Knex.Transaction,
    c: ClinicClient,
    actor: ClinicClientActor,
    reason: 'revoked' | 'client_left' | 'clinic_archived',
  ): Promise<Array<{ organizationId: string; userId: string }>> {
    if (c.kind !== 'FIELD') return [];
    const rows: Array<{ id: string; organization_id: string; user_id: string }> = await tx(
      'organization_memberships',
    )
      .where({ via_clinic_client_id: c.id, status: 'ACTIVE' })
      .forUpdate()
      .select('id', 'organization_id', 'user_id');
    for (const m of rows) {
      await tx('organization_memberships')
        .where({ id: m.id })
        .update({ status: 'LEFT', updated_at: tx.fn.now() });
      await tx('organization_supervisor_permissions').where({ membership_id: m.id }).del();
      await this.audit.record(
        {
          action: AuditAction.ORGANIZATION_MEMBER_REMOVED,
          entityType: AuditEntityType.ORGANIZATION_MEMBERSHIP,
          entityId: m.id,
          actorUserId: actor.actorUserId,
          metadata: {
            organizationId: m.organization_id,
            organizationType: 'FARM',
            userId: m.user_id,
            roleKey: 'VETERINARIAN',
            reason: `clinic_field_manage_${reason}`,
            clinicOrganizationId: c.organizationId,
            clinicClientId: c.id,
          },
          context: actor.context,
        },
        tx,
      );
    }
    return rows.map((m) => ({ organizationId: m.organization_id, userId: m.user_id }));
  }

  /** After the commit: the same event a normal removal emits (live permission refresh). */
  private publishMembershipsEnded(ended: Array<{ organizationId: string; userId: string }>): void {
    for (const m of ended) {
      this.events.publish('organization.member.removed', {
        organizationId: m.organizationId,
        userId: m.userId,
        reason: 'clinic_field_manage_ended',
      });
    }
  }

  // =====================================================================
  // access helpers for the medical records (Part 2)
  // =====================================================================

  /** The clinic's client, scoped to the clinic (404 otherwise). */
  async findInClinic(organizationId: string, clientId: string): Promise<ClinicClient> {
    return this.mustFind(organizationId, clientId);
  }

  /** Effective, normalized section layout of a client (override or clinic default). */
  async sectionsFor(client: ClinicClient): Promise<SectionSetting[]> {
    const m = await this.effectiveSections(client.organizationId, [client]);
    return m.get(client.id)?.sections ?? defaultSections(client.kind);
  }

  /**
   * The app account that currently stands for the client: the linked breeder
   * account, or the CURRENT owner of the field's farm. `null` unless the
   * relationship is a current, accepted link.
   */
  async currentClientUserId(client: ClinicClient): Promise<string | null> {
    if (client.linkStatus !== 'LINKED' || client.archivedAt) return null;
    if (PERSON_KINDS.has(client.kind)) return client.linkedUserId;
    if (!client.farmOrganizationId) return null;
    const farms = await this.clients.findFarmsByIds([client.farmOrganizationId]);
    return farms.get(client.farmOrganizationId)?.ownerUserId ?? null;
  }

  /**
   * The client viewer's gate for any record read: the caller is the client
   * side of a CURRENT, accepted relationship (not left, not archived by the
   * clinic, not declined) with an active clinic. Everything else — former
   * clients, old URLs, other users' ids — is a plain 404.
   */
  async viewerAccess(
    userId: string,
    relationId: string,
  ): Promise<{ client: ClinicClient; sections: SectionSetting[] }> {
    const c = await this.clients.findById(relationId);
    if (!c || c.linkStatus !== 'LINKED' || c.archivedAt || !(await this.isClientSide(userId, c))) {
      throw new NotFoundError('Clinic relationship not found');
    }
    const org = await this.organizations.findById(c.organizationId);
    if (!org || org.status !== 'ACTIVE') throw new NotFoundError('Clinic relationship not found');
    return { client: c, sections: viewerSections(c.kind, await this.sectionsFor(c)) };
  }

  async userDisplayName(userId: string): Promise<string | null> {
    const users = await this.clients.findUsersByIds([userId]);
    return users.get(userId)?.name ?? null;
  }

  // =====================================================================
  // helpers
  // =====================================================================

  private async mustFind(organizationId: string, clientId: string): Promise<ClinicClient> {
    const c = await this.clients.findInOrganization(organizationId, clientId);
    if (!c) throw new NotFoundError('Client not found');
    return c;
  }

  private async lockInOrg(
    organizationId: string,
    clientId: string,
    tx: Knex.Transaction,
  ): Promise<ClinicClient> {
    const c = await this.clients.findByIdForUpdate(clientId, tx);
    if (!c || c.organizationId !== organizationId) throw new NotFoundError('Client not found');
    return c;
  }

  private assertNotArchived(c: ClinicClient): void {
    if (c.archivedAt) {
      throw new ConflictError('This client is archived — restore it first', {
        code: ErrorCode.CLINIC_CLIENT_ARCHIVED,
      });
    }
  }

  private assertImage(mimeType: string, size: number): void {
    if (!Number.isInteger(size) || size <= 0 || size > MAX_IMAGE_BYTES) {
      throw new BadRequestError(`image exceeds the ${MAX_IMAGE_BYTES}-byte limit`, {
        code: ErrorCode.FILE_TOO_LARGE,
      });
    }
    if (!(ALLOWED_IMAGE_MIME as readonly string[]).includes(mimeType)) {
      throw new BadRequestError(`MIME type "${mimeType}" is not allowed`, {
        code: ErrorCode.UNSUPPORTED_FILE_TYPE,
      });
    }
  }

  /** A clinic never adds itself: not its owner, not one of its active members. */
  /**
   * What else a code that missed may be (only kinds other than `expected`):
   * the farm STAFF join code, an animal ID, an account ID or a field ID.
   * Says only the KIND — never resolves or links the other entity.
   */
  private async identifyOtherCode(
    raw: string,
    expected: 'account' | 'field',
  ): Promise<LookupCodeKind | null> {
    const v = raw.trim();
    if (!v) return null;
    if (v.toLowerCase().startsWith('bytari-farm:')) return 'farmJoin';
    if (expected !== 'field' && v.toLowerCase().startsWith(FIELD_QR_PREFIX)) return 'field';
    if (await this.clients.isFarmJoinCode(v.replace(/^id\s*:?\s*/i, '').toUpperCase())) {
      return 'farmJoin';
    }
    const code = parseUserPublicCode(v) ?? normalizeFarmCode(v);
    if (!/^[23456789ABCDEFGHJKMNPQRSTVWXYZ]{7}$/.test(code)) return null;
    const kinds = await this.clients.codeKinds(code);
    if (expected !== 'account' && kinds.account) return 'account';
    if (expected !== 'field' && kinds.field) return 'field';
    if (kinds.pet) return 'pet';
    return null;
  }

  private async isEligibleAccount(organizationId: string, userId: string): Promise<boolean> {
    const org = await this.organizations.findById(organizationId);
    if (!org || org.ownerUserId === userId) return false;
    const m = await this.memberships.findByUserAndOrg(userId, organizationId);
    return m?.status !== 'ACTIVE';
  }

  /**
   * Link an existing relationship again (left / refused field / unlinked, or a
   * legacy PENDING one): LINKED right away, back in the active list.
   */
  private async reRequest(
    existing: ClinicClient,
    actor: ClinicClientActor,
    tx: Knex.Transaction,
  ): Promise<{ client: ClinicClient; notify: boolean }> {
    const locked = (await this.clients.findByIdForUpdate(existing.id, tx)) ?? existing;
    if (locked.linkStatus === 'LINKED') {
      throw new ConflictError('Already linked to this clinic', {
        code: ErrorCode.CLINIC_CLIENT_ALREADY_EXISTS,
        details: [{ path: 'id', message: locked.id, rule: 'existingClientId' }],
      });
    }
    if (locked.archivedAt && locked.archiveReason === 'CLINIC') {
      throw new ConflictError('This client is archived — restore it first', {
        code: ErrorCode.CLINIC_CLIENT_ARCHIVED,
        details: [{ path: 'id', message: locked.id, rule: 'existingClientId' }],
      });
    }
    // Back in the clinic's active list, linked again. A re-link (linked
    // before) never re-exposes earlier history to the client.
    const updated = await this.clients.update(
      locked.id,
      {
        ...linkNowPatch(locked, new Date()),
        archivedAt: null,
        archivedByUserId: null,
        archiveReason: null,
      },
      tx,
    );
    await this.recordAudit(
      tx,
      ClinicClientAuditAction.CLINIC_CLIENT_LINK_REQUESTED,
      updated,
      actor,
      {
        reRequest: true,
        immediate: true,
      },
    );
    return { client: updated, notify: true };
  }

  private async isClientSide(userId: string, c: ClinicClient): Promise<boolean> {
    if (PERSON_KINDS.has(c.kind)) return c.linkedUserId === userId;
    if (!c.farmOrganizationId) return false;
    const farms = await this.clients.findFarmsByIds([c.farmOrganizationId]);
    return farms.get(c.farmOrganizationId)?.ownerUserId === userId;
  }

  private async effectiveSections(
    organizationId: string,
    clients: ClinicClient[],
  ): Promise<Map<string, { sections: SectionSetting[]; customized: boolean }>> {
    const defaults = new Map<string, unknown>();
    const out = new Map<string, { sections: SectionSetting[]; customized: boolean }>();
    for (const c of clients) {
      const orgId = c.organizationId || organizationId;
      const dKey = `${orgId}:${c.kind}`;
      if (c.sections == null && !defaults.has(dKey)) {
        defaults.set(dKey, await this.clients.getDefaults(orgId, c.kind));
      }
      const raw = c.sections ?? defaults.get(dKey) ?? defaultSections(c.kind);
      out.set(c.id, { sections: normalizeSections(c.kind, raw), customized: c.sections != null });
    }
    return out;
  }

  private async readUrl(key: string | null): Promise<string | null> {
    if (!key) return null;
    try {
      return (
        this.storage.getPublicUrl(key) ??
        (await this.storage.getSignedUrl(key, {
          operation: 'get',
          expiresIn: READ_URL_TTL_SECONDS,
        }))
      );
    } catch (err) {
      this.log.warn({ err, key }, 'could not build a read URL');
      return null;
    }
  }

  private async toClinicDTOs(
    organizationId: string,
    clients: ClinicClient[],
  ): Promise<ClinicClientDTO[]> {
    const farms = await this.clients.findFarmsByIds(
      clients.map((c) => c.farmOrganizationId).filter((x): x is string => !!x),
    );
    const users = await this.clients.findUsersByIds(
      clients.map((c) => c.linkedUserId).filter((x): x is string => !!x),
    );
    const sections = await this.effectiveSections(organizationId, clients);
    return Promise.all(
      clients.map(async (c) => {
        const farm = c.farmOrganizationId ? farms.get(c.farmOrganizationId) : undefined;
        const user = c.linkedUserId ? users.get(c.linkedUserId) : undefined;
        const linked = c.linkStatus === 'LINKED';
        // The farm's contact details and photo (read live) reach the clinic only
        // while the owner's consent stands — never before acceptance or after leaving.
        const consented = linked;
        const s = sections.get(c.id) ?? { sections: defaultSections(c.kind), customized: false };
        return {
          id: c.id,
          kind: c.kind,
          // A field is the farm itself — name / phone / address are read live.
          displayName: farm?.name ?? c.displayName,
          phone: farm
            ? consented
              ? farm.phone
              : null
            : (c.phone ?? (linked ? (user?.phone ?? null) : null)),
          address: farm ? (consented ? farm.address : null) : c.address,
          animalTypes: farm ? farm.species : c.animalTypes,
          customerType: c.customerType,
          clinicNote: c.clinicNote,
          photoUrl: await this.readUrl(farm ? (consented ? farm.imageKey : null) : c.photoKey),
          linkStatus: c.linkStatus,
          linkedUser: user
            ? { id: user.id, name: user.name, publicCode: linked ? user.publicCode : null }
            : null,
          // Who "تواصل → محادثة" opens a chat with: the linked account, or the
          // field's owner — only while the relationship is LINKED.
          contactUserId: linked ? (farm ? farm.ownerUserId : (c.linkedUserId ?? null)) : null,
          farm: farm
            ? { id: farm.id, name: farm.name, publicCode: farm.publicCode, species: farm.species }
            : null,
          fieldManageAllowed: this.fieldManageOpen(c),
          archivedAt: c.archivedAt?.toISOString() ?? null,
          archiveReason: c.archiveReason,
          sections: s.sections,
          sectionsCustomized: s.customized,
          createdAt: c.createdAt.toISOString(),
        };
      }),
    );
  }

  private async toRelationDTOs(clients: ClinicClient[]): Promise<ClientRelationDTO[]> {
    const visible = clients.filter((c) => c.linkStatus !== 'DECLINED');
    const clinics = await this.clients.findClinicsByIds([
      ...new Set(visible.map((c) => c.organizationId)),
    ]);
    const farms = await this.clients.findFarmsByIds(
      visible.map((c) => c.farmOrganizationId).filter((x): x is string => !!x),
    );
    const sections = await this.effectiveSections('', visible);
    const out: ClientRelationDTO[] = [];
    for (const c of visible) {
      const clinic = clinics.get(c.organizationId);
      if (!clinic) continue;
      const org = await this.organizations.findById(c.organizationId);
      // A deleted clinic disappears from the viewer.
      if (!org || org.status === 'DEACTIVATED') continue;
      const farm = c.farmOrganizationId ? farms.get(c.farmOrganizationId) : undefined;
      const previous = c.linkStatus === 'LEFT' || (c.linkStatus === 'LINKED' && !!c.archivedAt);
      out.push({
        relationId: c.id,
        kind: c.kind,
        linkStatus: c.linkStatus,
        clinic: {
          id: clinic.id,
          name: clinic.name,
          type: clinic.type,
          address: clinic.address,
          phone: clinic.phone,
          logoUrl: await this.readUrl(clinic.logoKey),
        },
        farm: farm ? { id: farm.id, name: farm.name, publicCode: farm.publicCode } : null,
        fieldManageAllowed: !previous && this.fieldManageOpen(c),
        // Only a current, accepted relationship exposes sections.
        sections:
          c.linkStatus === 'LINKED' && !previous
            ? viewerSections(c.kind, sections.get(c.id)?.sections ?? defaultSections(c.kind))
            : [],
        requestedAt: c.linkRequestedAt?.toISOString() ?? null,
        leftAt: c.leftAt?.toISOString() ?? null,
        previous,
      });
    }
    return out;
  }

  private async recordAudit(
    tx: Knex.Transaction,
    action: string,
    client: ClinicClient,
    actor: ClinicClientActor,
    extra: Record<string, unknown> = {},
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        entityType: ClinicClientAuditEntity.CLINIC_CLIENT,
        entityId: client.id,
        actorUserId: actor.actorUserId,
        metadata: {
          organizationId: client.organizationId,
          kind: client.kind,
          linkStatus: client.linkStatus,
          ...extra,
        },
        context: actor.context,
      },
      tx,
    );
  }

  private publishLink(name: string, client: ClinicClient, targetUserId: string): void {
    this.events.publish(name, {
      relationId: client.id,
      organizationId: client.organizationId,
      kind: client.kind,
      farmOrganizationId: client.farmOrganizationId,
      targetUserId,
    });
  }

  private async publishToClinic(
    name: string,
    client: ClinicClient,
    actorUserId: string,
  ): Promise<void> {
    const org = await this.organizations.findById(client.organizationId);
    this.events.publish(name, {
      relationId: client.id,
      organizationId: client.organizationId,
      ownerUserId: org?.ownerUserId ?? null,
      kind: client.kind,
      farmOrganizationId: client.farmOrganizationId,
      actorUserId,
    });
  }
}
