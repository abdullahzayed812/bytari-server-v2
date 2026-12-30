/**
 * Organization RBAC catalogue — CONCEPTUALLY SEPARATE from the global RBAC of
 * Phase 2 (`src/modules/rbac/rbac.constants.ts`). Seeded into
 * `organization_roles` / `organization_permissions` / `organization_role_permissions`
 * by `0030_organization_rbac`. DB CHECK constraints mirror the key lists.
 */

export const ORG_ROLE_KEYS = ['OWNER', 'VETERINARIAN', 'SUPERVISOR', 'STAFF'] as const;
export type OrgRoleKey = (typeof ORG_ROLE_KEYS)[number];
export const OWNER_ORG_ROLE_KEY = 'OWNER' satisfies OrgRoleKey;
export const SUPERVISOR_ORG_ROLE_KEY = 'SUPERVISOR' satisfies OrgRoleKey;

export const ORG_PERMISSION_KEYS = [
  'organization.read',
  'organization.update',
  'member.read',
  'member.add',
  'member.remove',
  'member.update',
  'supervisor.read',
  'supervisor.assign',
  'supervisor.remove',
  'organization.veterinarian.read',
  'organization.veterinarian.manage',
  // --- Veterinary care (Phase 5) — CLINIC organizations ---
  // On top of these permissions every clinic read / write is limited to rows
  // the clinic itself created (`organization_id`). `animal.veterinary.access.read`
  // = see the clinic's pets + open a pet by its short ID. `.manage` is retained
  // for compatibility (it used to gate the retired per-animal access grant).
  'animal.veterinary.access.read',
  'animal.veterinary.access.manage',
  'medical_record.read',
  'medical_record.create',
  'medical_record.update',
  'medical_record.delete',
  'vaccination.read',
  'vaccination.create',
  'vaccination.update',
  'vaccination.delete',
  // --- Farms & poultry (Phase 6) — FARM organizations ---
  // The join-code flow needs no permission (it is gated on APPROVED-vet status);
  // join-code regeneration reuses `organization.update`.
  'farm.poultry.read',
  'farm.poultry.create',
  'farm.poultry.update',
  'farm.poultry.delete',
  // --- Sheep Farms & Cattle Farms (mirrors farm.poultry.* — the batch entity
  // is the only genuinely species-specific permission; daily_record/expense/
  // health_event/appointment/case/subscription below are already shared) ---
  'farm.sheep_batch.read',
  'farm.sheep_batch.create',
  'farm.sheep_batch.update',
  'farm.sheep_batch.delete',
  'farm.cattle_batch.read',
  'farm.cattle_batch.create',
  'farm.cattle_batch.update',
  'farm.cattle_batch.delete',
  // --- Poultry Farm operations (Poultry Farms module) — FARM organizations ---
  // The Farm Details screen: daily records + weekly/batch summaries, expenses,
  // treatments & vaccinations, appointments, individual cases. The farm-profile
  // header (image / address / capacity / establishment date / category) reuses
  // `organization.update`. Batch/weekly summaries read with `farm.poultry.read`.
  'farm.daily_record.read',
  'farm.daily_record.create',
  'farm.daily_record.update',
  'farm.daily_record.delete',
  'farm.expense.read',
  'farm.expense.create',
  'farm.expense.update',
  'farm.expense.delete',
  'farm.health_event.read',
  'farm.health_event.create',
  'farm.health_event.update',
  'farm.health_event.delete',
  'farm.appointment.read',
  'farm.appointment.create',
  'farm.appointment.update',
  'farm.appointment.delete',
  'farm.case.read',
  'farm.case.create',
  'farm.case.update',
  'farm.case.delete',
  // --- Farm subscription (Poultry Farm Approval & Subscription module) ---
  // Subscription dates live on `farm_details`, computed to a status
  // server-side. `read` is granted like every other `farm.*.read` key;
  // `manage` (set dates directly, approve/reject renewal requests) is granted
  // to NOBODY by default — reachable only via the OWNER override or an
  // explicit per-membership SUPERVISOR grant (the "Responsible Supervisor").
  'farm.subscription.read',
  'farm.subscription.manage',
  // --- Farm financials — estimated profit + expected sale price. Granted to
  // NOBODY by default (OWNER override / ADMIN): a farm's vets and employees see
  // operational data only; an owner may grant it to a supervisor explicitly.
  'farm.financials.read',
  // --- Selling / closing a batch (poultry flock, sheep or cattle batch status
  // change). Owner-level like financials: granted to NOBODY by default (OWNER
  // override / ADMIN / an explicit supervisor grant) — farm veterinarians and
  // employees run operations but never sell.
  'farm.batch.sell',
  // --- Veterinary store products (Phase 10; extended to Veterinary Offices) —
  // VETERINARY_STORE / VETERINARY_OFFICE organizations ---
  // Stock changes are `product.inventory.adjust`, NOT `product.update` — a
  // controlled operation, never a free-form field edit.
  'product.read',
  'product.create',
  'product.update',
  'product.delete',
  'product.inventory.adjust',
  // --- Organization stores (Clinic Store + Veterinary Office Store) — the
  // incoming orders of a CLINIC / VETERINARY_OFFICE. Products reuse the
  // `product.*` keys above. Granted to NO role by default: the OWNER override,
  // ADMIN, or an explicit per-membership "store supervisor" grant.
  'store.order.read',
  'store.order.manage',
  // --- Clinic appointments (Pet Owner ↔ Clinic booking) — CLINIC organizations ---
  // The Pet Owner books via authentication + pet-ownership only (no org
  // permission, like `animal.create`). These gate the future Clinic Dashboard:
  // `read` to view incoming requests, `manage` to accept / reject / propose a
  // reschedule / update status / complete.
  'clinic.appointment.read',
  'clinic.appointment.manage',
  // --- Clinic Dashboard V36: breeders ("المربون") + fields ("الحقول") — CLINIC only ---
  // `read` = the lists / profiles; `manage` = add, edit, link, archive, restore
  // and the section settings. Granted to clinic VETERINARIAN + STAFF.
  'clinic.client.read',
  'clinic.client.manage',
  // --- Clinic Dashboard V36 Part 2: breeder / field medical records — CLINIC only ---
  // Client-level records (never the pet model). `treatment` = treat + rx,
  // `vaccination` = vacc + remind, `lab.request` / `lab.result` split the lab
  // workflow, `notes.read` = the clinic's private notes. VETERINARIAN: all;
  // STAFF: all but delete.
  'clinic.medical.read',
  'clinic.medical.create',
  'clinic.medical.update',
  'clinic.medical.delete',
  'clinic.medical.treatment.manage',
  'clinic.medical.vaccination.manage',
  'clinic.medical.lab.request',
  'clinic.medical.lab.result',
  'clinic.medical.notes.read',
  // --- Client accounts, debt ledger & collections — CLINIC + VETERINARY_OFFICE ---
  // One account per client relationship (breeder / field / office customer).
  // `read` = balances, ledger, statements, the debts page; `charge` = a new
  // debt; `payment` = a payment received; `reverse` = an audited correction
  // (owner override / explicit supervisor grant only — no role gets it).
  'client.account.read',
  'client.account.charge',
  'client.account.payment',
  'client.account.reverse',
  // --- Veterinary Office Dashboard V47 customers ("الزبائن") — VETERINARY_OFFICE only ---
  'office.customer.read',
  'office.customer.manage',
  // --- Inventory, sales receipts & returns — CLINIC + VETERINARY_OFFICE ---
  // The private stock ("المواد والمخزون", separate from the public store
  // catalogue), receipts ("بيع جديد" / "الوصولات") and returns. `cost.read` =
  // purchase prices (management only); `stock.adjust` = a count correction;
  // `item.delete` = permanent delete. Those three go to no role by default.
  'inventory.item.read',
  'inventory.item.manage',
  'inventory.item.delete',
  'inventory.cost.read',
  'inventory.stock.adjust',
  'sale.read',
  'sale.create',
  'sale.return',
  // Receipt corrections — "تعديل الوصل" (void + reissue) and "حذف الوصل" (void).
  // History is kept; no role by default (owner override / explicit grant).
  'sale.edit',
  'sale.delete',
  // Finance slice B — suppliers, purchases ("المشتريات"), expenses and the
  // profit report. All carry cost / profit: no role gets them by default.
  'supplier.read',
  'supplier.manage',
  'supplier.payment',
  'purchase.read',
  'purchase.create',
  'purchase.return',
  'expense.read',
  'expense.manage',
  'finance.report.read',
  // Slice C — "سجل النشاط" (who did what in this organization) and
  // "إعدادات الوصل" (receipt template / colours / logo). No role by default.
  'org.activity.read',
  'receipt.settings.manage',
  // Clinic Dashboard V36 "إدارة المنشورات" — the clinic's posts (public profile
  // feed). No role by default: the OWNER or an explicit supervisor grant.
  'organization.post.manage',
  // --- Veterinary Syndicates / Unions — SYNDICATE organizations ---
  // A syndicate (main or subordinate/branch) has NO self-service creation —
  // an ADMIN creates it directly and becomes its OWNER, then assigns
  // authorized officers as SUPERVISOR members with a subset of these keys
  // (the same "assign supervisor + pick permissions" flow every other
  // organization type already uses).
  'syndicate.profile.manage',
  'syndicate.announcement.manage',
  'syndicate.submission.read',
  'syndicate.submission.respond',
  // Registered members ("التسجيل في النقابة", `syndicate_registrations`) —
  // view the member list/details, remove a registration, and message members
  // (one-to-one SYNDICATE_MEMBER chat + the "رسالة إلى الأعضاء" broadcast).
  'syndicate.member.read',
  'syndicate.member.manage',
  'syndicate.member.message',
  // --- Organization → followers broadcast (Veterinary Office Dashboard "إرسال
  // رسالة للمتابعين") — generic across any organization type with followers, so a
  // future Clinic Dashboard can reuse it without a second broadcast system. Granted
  // to NOBODY by default (OWNER override only), same as `farm.subscription.manage` —
  // a mass-send action is sensitive enough to require an explicit supervisor grant. ---
  'organization.broadcast.send',
  // --- Global Chat rooms — CHAT_ROOM organizations ---
  // A room has NO self-service creation, same as SYNDICATE — an ADMIN creates
  // it and assigns authorized moderators as SUPERVISOR members with a subset
  // of these keys (plus the already-generic `member.read`/`member.remove` for
  // removing a disruptive member — no `chat_room.member.remove` duplicate).
  // Joining/leaving/messaging need no permission (public, gated only on the
  // room being ACTIVE), mirroring the farm join-code flow.
  'chat_room.rules.manage',
  'chat_room.message.delete',
] as const;
export type OrgPermissionKey = (typeof ORG_PERMISSION_KEYS)[number];

export const ORG_ROLE_DEFINITIONS: Record<OrgRoleKey, { name: string; description: string }> = {
  OWNER: {
    name: 'Owner',
    description:
      'Full control of the organization (within the organization permission catalogue). Bypasses per-permission checks via the organization-owner override.',
  },
  VETERINARIAN: {
    name: 'Veterinarian',
    description:
      'A veterinarian working with the organization. Must be a globally APPROVED veterinarian.',
  },
  SUPERVISOR: {
    name: 'Supervisor',
    description:
      'A veterinarian granted an explicitly-selected set of organization permissions by the owner. Has NO permissions by role alone.',
  },
  STAFF: {
    name: 'Staff',
    description: 'A non-veterinarian member of the organization.',
  },
};

export const ORG_PERMISSION_DEFINITIONS: Record<OrgPermissionKey, string> = {
  'organization.read': 'View the organization profile',
  'organization.update': 'Update the organization profile',
  'member.read': 'List and view organization members',
  'member.add': 'Add members to the organization',
  'member.remove': 'Remove members from the organization',
  'member.update': 'Change a member’s organization role or status',
  'supervisor.read': 'View organization supervisors',
  'supervisor.assign': 'Assign organization supervisors and choose their permissions',
  'supervisor.remove': 'Remove organization supervisors',
  'organization.veterinarian.read': 'View the organization’s veterinarians',
  'organization.veterinarian.manage': 'Manage the organization’s veterinarian relationships',
  'animal.veterinary.access.read': 'View the animals this clinic has veterinary access to',
  'animal.veterinary.access.manage': 'Grant or revoke this clinic’s veterinary access to an animal',
  'medical_record.read': 'Read an animal’s medical records (clinic must have veterinary access)',
  'medical_record.create': 'Add a medical record for an animal the clinic has access to',
  'medical_record.update': 'Update a medical record recorded by this clinic',
  'medical_record.delete': 'Delete a medical record recorded by this clinic',
  'vaccination.read': 'Read an animal’s vaccinations (clinic must have veterinary access)',
  'vaccination.create': 'Add a vaccination for an animal the clinic has access to',
  'vaccination.update': 'Update a vaccination recorded by this clinic',
  'vaccination.delete': 'Delete a vaccination recorded by this clinic',
  'farm.poultry.read': 'View this farm’s poultry flocks',
  'farm.poultry.create': 'Register a poultry flock for this farm',
  'farm.poultry.update': 'Update this farm’s poultry flocks',
  'farm.poultry.delete': 'Delete this farm’s poultry flocks',
  'farm.sheep_batch.read': 'View this farm’s sheep batches',
  'farm.sheep_batch.create': 'Register a sheep batch for this farm',
  'farm.sheep_batch.update': 'Update this farm’s sheep batches',
  'farm.sheep_batch.delete': 'Delete this farm’s sheep batches',
  'farm.cattle_batch.read': 'View this farm’s cattle batches',
  'farm.cattle_batch.create': 'Register a cattle batch for this farm',
  'farm.cattle_batch.update': 'Update this farm’s cattle batches',
  'farm.cattle_batch.delete': 'Delete this farm’s cattle batches',
  'farm.daily_record.read': 'View a poultry batch’s daily records and weekly summary',
  'farm.daily_record.create': 'Add a daily record for a poultry batch',
  'farm.daily_record.update': 'Update a poultry batch’s daily record',
  'farm.daily_record.delete': 'Delete a poultry batch’s daily record',
  'farm.expense.read': 'View this farm’s expenses',
  'farm.expense.create': 'Record an expense for this farm',
  'farm.expense.update': 'Update this farm’s expenses',
  'farm.expense.delete': 'Delete this farm’s expenses',
  'farm.health_event.read': 'View this farm’s treatments and vaccinations',
  'farm.health_event.create': 'Record a treatment or vaccination for this farm',
  'farm.health_event.update': 'Update this farm’s treatments and vaccinations',
  'farm.health_event.delete': 'Delete this farm’s treatments and vaccinations',
  'farm.appointment.read': 'View this farm’s appointments',
  'farm.appointment.create': 'Schedule an appointment for this farm',
  'farm.appointment.update': 'Update this farm’s appointments',
  'farm.appointment.delete': 'Delete this farm’s appointments',
  'farm.case.read': 'View this farm’s individual cases',
  'farm.case.create': 'Open an individual case for this farm',
  'farm.case.update': 'Update this farm’s individual cases',
  'farm.case.delete': 'Delete this farm’s individual cases',
  'farm.subscription.read': 'View this farm’s subscription period and renewal requests',
  'farm.subscription.manage':
    'Set this farm’s subscription period and approve/reject its renewal requests',
  'farm.financials.read': 'See the farm’s estimated profit and expected sale prices',
  'farm.batch.sell': 'Sell / close a farm batch (and reopen it)',
  'product.read': 'View this store/office’s products',
  'product.create': 'Add a product to this store/office',
  'product.update': 'Update this store/office’s products (profile fields, not stock)',
  'product.delete': 'Deactivate (soft-delete) this store/office’s products',
  'product.inventory.adjust': 'Adjust a product’s stock quantity',
  'store.order.read': 'View this clinic/office store’s incoming orders',
  'store.order.manage':
    'Confirm, process, ship, deliver or cancel this clinic/office store’s orders',
  'clinic.appointment.read': 'View appointment requests booked with this clinic',
  'clinic.client.read': 'View this clinic’s breeders and fields (clinic dashboard)',
  'clinic.client.manage':
    'Add, edit, link, archive and restore this clinic’s breeders and fields, and set their sections',
  'clinic.medical.read': 'View the medical records of this clinic’s breeders and fields',
  'clinic.medical.create': 'Add medical records for this clinic’s breeders and fields',
  'clinic.medical.update': 'Edit medical records of this clinic’s breeders and fields',
  'clinic.medical.delete': 'Delete medical records of this clinic’s breeders and fields',
  'clinic.medical.treatment.manage': 'Record treatments and prescriptions for breeders and fields',
  'client.account.read': 'View client accounts, balances, ledger entries and statements',
  'client.account.charge': 'Record an amount a client owes (new debt)',
  'client.account.payment': 'Record a payment received from a client',
  'client.account.reverse': 'Reverse a posted ledger entry (audited correction; history is kept)',
  'office.customer.read': 'View this veterinary office’s customers',
  'office.customer.manage':
    'Add, edit, link, archive and restore this veterinary office’s customers',
  'inventory.item.read': 'View the organization’s private stock items',
  'inventory.item.manage': 'Add and edit stock items, add batches, archive and restore items',
  'inventory.item.delete':
    'Permanently delete an archived stock item (receipts and history are kept)',
  'inventory.cost.read': 'See and set purchase prices (cost) of stock items',
  'inventory.stock.adjust': 'Correct the on-hand quantity of a batch',
  'sale.read': 'View sales receipts and returns',
  'sale.create': 'Issue a sales receipt (cash, partial or on credit)',
  'sale.return': 'Record a return against a sales receipt',
  'sale.edit':
    'Correct a sales receipt (the receipt is voided and a corrected one is issued; history is kept)',
  'sale.delete': 'Delete (void) a sales receipt: stock is restored and its debt credited',
  'supplier.read': 'View suppliers, their purchases and what is owed to them',
  'supplier.manage': 'Add, edit, archive and restore suppliers',
  'supplier.payment': 'Record a payment to a supplier',
  'purchase.read': 'View purchase invoices and purchase returns',
  'purchase.create': 'Record a purchase from a supplier (adds stock)',
  'purchase.return': 'Return purchased items to the supplier',
  'expense.read': 'View the organization’s expenses',
  'expense.manage': 'Record and remove expenses',
  'finance.report.read': 'View sales, cost, expense and profit reports',
  'org.activity.read': 'View the organization’s staff activity log',
  'receipt.settings.manage': 'Change the receipt template, colours and logo',
  'organization.post.manage': 'Create, edit, publish, pin and delete the organization’s posts',
  'clinic.medical.vaccination.manage':
    'Record group vaccinations and reminders for breeders and fields',
  'clinic.medical.lab.request': 'Request laboratory tests for breeders and fields',
  'clinic.medical.lab.result': 'Enter and edit laboratory results for breeders and fields',
  'clinic.medical.notes.read': 'View and write the clinic’s private notes on breeders and fields',
  'clinic.appointment.manage':
    'Accept, reject, reschedule, complete or update the status of this clinic’s appointments',
  'syndicate.profile.manage': 'Update this syndicate’s profile fields and logo',
  'syndicate.announcement.manage': 'Create, update and delete this syndicate’s announcements',
  'syndicate.submission.read': 'View this syndicate’s requests and inquiries',
  'syndicate.submission.respond': 'Respond to and close this syndicate’s requests and inquiries',
  'syndicate.member.read': 'View this syndicate’s registered members and their basic details',
  'syndicate.member.manage': 'Remove a member’s registration from this syndicate',
  'syndicate.member.message':
    'Message this syndicate’s registered members (one-to-one or all at once)',
  'organization.broadcast.send': 'Send a message to everyone following this organization',
  'chat_room.rules.manage': 'Update this chat room’s rules, image and pinned message',
  'chat_room.message.delete': 'Delete another member’s inappropriate message in this chat room',
};

/**
 * Role → permission grants applied by the seed.
 * - OWNER: empty — full access via the organization-owner override.
 * - SUPERVISOR: only `organization.read` (every member can view the profile
 *   the dashboards load first); the owner selects the rest per-membership.
 */
export const ORG_ROLE_PERMISSIONS: Record<OrgRoleKey, OrgPermissionKey[]> = {
  OWNER: [],
  SUPERVISOR: ['organization.read'],
  VETERINARIAN: [
    'organization.read',
    'member.read',
    'organization.veterinarian.read',
    // An office / store veterinarian views the product catalogue (read only,
    // same as STAFF) — the office dashboard is gated on it.
    'product.read',
    // Phase 5: an assigned clinic veterinarian gets full CRUD on the veterinary
    // history of animals the clinic has access to (docs 01 §1.3.3, UC-016/UC-017),
    // and can see the clinic's patient list. Deciding WHICH animals the clinic
    // takes on (`animal.veterinary.access.manage`) stays an owner / supervisor
    // action so a veterinarian never gains blanket access to every animal.
    'animal.veterinary.access.read',
    'medical_record.read',
    'medical_record.create',
    'medical_record.update',
    'medical_record.delete',
    'vaccination.read',
    'vaccination.create',
    'vaccination.update',
    'vaccination.delete',
    // A farm veterinarian runs the farm's batches operationally: reads and
    // updates them, but CREATING or deleting a batch, selling it
    // (`farm.batch.sell`) and the financials (`farm.financials.read`) stay with
    // the owner / admin / an explicitly granted supervisor.
    'farm.poultry.read',
    'farm.poultry.update',
    'farm.sheep_batch.read',
    'farm.sheep_batch.update',
    'farm.cattle_batch.read',
    'farm.cattle_batch.update',
    // Poultry Farm operations — the farm veterinarian runs day-to-day
    // operations on the Farm Details screen.
    'farm.daily_record.read',
    'farm.daily_record.create',
    'farm.daily_record.update',
    'farm.daily_record.delete',
    'farm.expense.read',
    'farm.expense.create',
    'farm.expense.update',
    'farm.expense.delete',
    'farm.health_event.read',
    'farm.health_event.create',
    'farm.health_event.update',
    'farm.health_event.delete',
    'farm.appointment.read',
    'farm.appointment.create',
    'farm.appointment.update',
    'farm.appointment.delete',
    'farm.case.read',
    'farm.case.create',
    'farm.case.update',
    'farm.case.delete',
    'farm.subscription.read',
    // Clinic appointments — a clinic veterinarian runs the appointment desk on
    // the future Clinic Dashboard.
    'clinic.appointment.read',
    'clinic.appointment.manage',
    // Clinic Dashboard V36 breeders + fields.
    'clinic.client.read',
    'clinic.client.manage',
    // … and their medical records (Part 2).
    'clinic.medical.read',
    'clinic.medical.create',
    'clinic.medical.update',
    'clinic.medical.delete',
    'clinic.medical.treatment.manage',
    'clinic.medical.vaccination.manage',
    'clinic.medical.lab.request',
    'clinic.medical.lab.result',
    'clinic.medical.notes.read',
    // Client accounts: take payments and record debts (never reverse) and run
    // an office's customer list. Org-type gated by the routes.
    'client.account.read',
    'client.account.charge',
    'client.account.payment',
    'office.customer.read',
    'office.customer.manage',
    // Inventory + sales: sell, return and keep stock — never the cost, a count
    // correction or a permanent delete (owner / explicit grant).
    'inventory.item.read',
    'inventory.item.manage',
    'sale.read',
    'sale.create',
    'sale.return',
  ],
  // Farm STAFF (employees) view the batches and do the day-to-day operational
  // entry — daily records, treatments & vaccinations (health events),
  // expenses, appointments and cases (create + update, never delete). Batch
  // create/update/delete, selling and financials are NOT theirs.
  // Phase 10: veterinary-store STAFF can view the product catalogue; create /
  // update / delete / inventory stay with the OWNER (override) or an explicitly
  // assigned SUPERVISOR — a Supervisor gets NO product permission by default.
  STAFF: [
    // See the other members (e.g. a farm's vet ↔ its employees) — read only;
    // removing / changing members stays with the owner (final corrections §9).
    'member.read',
    'organization.read',
    'farm.poultry.read',
    'farm.sheep_batch.read',
    'farm.cattle_batch.read',
    'farm.daily_record.read',
    'farm.daily_record.create',
    'farm.daily_record.update',
    'farm.expense.read',
    'farm.expense.create',
    'farm.expense.update',
    'farm.health_event.read',
    'farm.health_event.create',
    'farm.health_event.update',
    'farm.appointment.read',
    'farm.appointment.create',
    'farm.appointment.update',
    'farm.case.read',
    'farm.case.create',
    'farm.case.update',
    'farm.subscription.read',
    'product.read',
    'clinic.appointment.read',
    // Clinic STAFF (employees) find the clinic's pets and enter medical records,
    // vaccinations and reminders (create + update, never delete — like farm
    // STAFF). The clinical routes are CLINIC-only (`withClinic`), so these
    // grants do nothing in a farm / office / store.
    'animal.veterinary.access.read',
    'medical_record.read',
    'medical_record.create',
    'medical_record.update',
    'vaccination.read',
    'vaccination.create',
    'vaccination.update',
    // Clinic Dashboard V36 breeders + fields.
    'clinic.client.read',
    'clinic.client.manage',
    // … and their medical records (Part 2) — never delete, like the pet model.
    'clinic.medical.read',
    'clinic.medical.create',
    'clinic.medical.update',
    'clinic.medical.treatment.manage',
    'clinic.medical.vaccination.manage',
    'clinic.medical.lab.request',
    'clinic.medical.lab.result',
    'clinic.medical.notes.read',
    // Client accounts: take payments and record debts (never reverse) and run
    // an office's customer list. Org-type gated by the routes.
    'client.account.read',
    'client.account.charge',
    'client.account.payment',
    'office.customer.read',
    'office.customer.manage',
    // Inventory + sales: sell, return and keep stock — never the cost, a count
    // correction or a permanent delete (owner / explicit grant).
    'inventory.item.read',
    'inventory.item.manage',
    'sale.read',
    'sale.create',
    'sale.return',
  ],
};

/**
 * The store-only permission set: product management + incoming orders. A
 * CLINIC / VETERINARY_OFFICE owner may make ANY existing member (e.g. a
 * non-veterinarian employee) a "store supervisor" holding only these keys
 * (plus what their previous role already allowed) — see
 * `OrganizationPolicy.assertCanBeSupervisor`.
 */
export const STORE_SUPERVISOR_PERMISSION_KEYS = [
  'product.read',
  'product.create',
  'product.update',
  'product.delete',
  'product.inventory.adjust',
  'store.order.read',
  'store.order.manage',
] as const satisfies readonly OrgPermissionKey[];

/** Organization types that run a store with orders (Clinic Store / Veterinary Office Store). */
export const STORE_ORGANIZATION_TYPES = ['CLINIC', 'VETERINARY_OFFICE'] as const;

export function isOrgRoleKey(value: string): value is OrgRoleKey {
  return (ORG_ROLE_KEYS as readonly string[]).includes(value);
}

export function isOrgPermissionKey(value: string): value is OrgPermissionKey {
  return (ORG_PERMISSION_KEYS as readonly string[]).includes(value);
}
