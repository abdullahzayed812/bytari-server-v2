/**
 * Stable, machine-readable error codes returned in the API error envelope.
 * Clients should branch on these, never on human-readable messages.
 */
export const ErrorCode = {
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  BAD_REQUEST: 'BAD_REQUEST',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CONFLICT: 'CONFLICT',
  UNPROCESSABLE_ENTITY: 'UNPROCESSABLE_ENTITY',
  RATE_LIMITED: 'RATE_LIMITED',
  /** Request body exceeded the configured `BODY_LIMIT`. */
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  /** Request `Content-Type` / charset / encoding is not accepted. */
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',

  // --- Identity & authorization (Phase 2) ---
  /** Wrong email/password on login. Deliberately generic. */
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  /** `POST /auth/change-password` — the current password did not match (400, never 401). */
  INVALID_CURRENT_PASSWORD: 'INVALID_CURRENT_PASSWORD',
  /** `POST /auth/change-password` — the new password equals the current one. */
  PASSWORD_UNCHANGED: 'PASSWORD_UNCHANGED',
  /** Access token missing, malformed, expired or signature-invalid. */
  INVALID_TOKEN: 'INVALID_TOKEN',
  /** Refresh token unknown, expired, revoked or replayed. */
  INVALID_REFRESH_TOKEN: 'INVALID_REFRESH_TOKEN',
  /** Authenticated but the account is SUSPENDED or DEACTIVATED. */
  ACCOUNT_INACTIVE: 'ACCOUNT_INACTIVE',
  /** Caller lacks the permission required for the route. */
  PERMISSION_DENIED: 'PERMISSION_DENIED',
  /**
   * Correct credentials / a live session, but the account's email is not
   * verified yet. On `login` this is a 403 with NO tokens issued. On
   * `authenticate` (a route outside the pending-verification self-service
   * allowlist) this is a 401 — the token is real but not sufficient here.
   */
  EMAIL_VERIFICATION_REQUIRED: 'EMAIL_VERIFICATION_REQUIRED',
  /**
   * 403 from `authenticate`: a VETERINARIAN-registered account whose application
   * is not APPROVED yet (not submitted / pending / rejected) — only the onboarding
   * allowlist is reachable. Not a session problem: the client must not sign out.
   */
  VETERINARIAN_ACCOUNT_PENDING_APPROVAL: 'VETERINARIAN_ACCOUNT_PENDING_APPROVAL',
  /** `verify-email` code is wrong, or the email has no outstanding code (never distinguished — anti-enumeration). */
  INVALID_VERIFICATION_CODE: 'INVALID_VERIFICATION_CODE',
  /** `verify-email` code was structurally the current one but its TTL passed. */
  VERIFICATION_CODE_EXPIRED: 'VERIFICATION_CODE_EXPIRED',
  /** Too many wrong `verify-email` attempts against the current code — request a resend. */
  TOO_MANY_VERIFICATION_ATTEMPTS: 'TOO_MANY_VERIFICATION_ATTEMPTS',

  // --- Organizations (Phase 3) ---
  /** Creating/owning a CLINIC or FARM requires an APPROVED veterinarian. */
  VETERINARIAN_APPROVAL_REQUIRED: 'VETERINARIAN_APPROVAL_REQUIRED',
  /** Organization is not ACTIVE — normal operations are restricted (ADMIN exempt). */
  ORGANIZATION_NOT_ACTIVE: 'ORGANIZATION_NOT_ACTIVE',

  // --- Animals (Phase 4) ---
  /** The animal is DEACTIVATED — updates and ownership transfers are refused. */
  ANIMAL_NOT_ACTIVE: 'ANIMAL_NOT_ACTIVE',
  /** Ownership transfer target is invalid (missing, inactive, or already the owner). */
  INVALID_TRANSFER_TARGET: 'INVALID_TRANSFER_TARGET',
  /** An open (PENDING) transfer request already exists for this animal. */
  TRANSFER_REQUEST_ALREADY_OPEN: 'TRANSFER_REQUEST_ALREADY_OPEN',
  /** Accept/reject/cancel attempted on a request that is not PENDING. */
  TRANSFER_REQUEST_NOT_PENDING: 'TRANSFER_REQUEST_NOT_PENDING',

  // --- Veterinary care (Phase 5) ---
  /**
   * The organization's type does not support this operation — veterinary access /
   * medical records require a CLINIC; poultry requires a FARM.
   */
  ORGANIZATION_TYPE_NOT_SUPPORTED: 'ORGANIZATION_TYPE_NOT_SUPPORTED',

  // --- Farms & poultry (Phase 6) ---
  /** The join code did not resolve to a farm. Deliberately generic. */
  INVALID_JOIN_CODE: 'INVALID_JOIN_CODE',
  /** The poultry flock is CLOSED — updates are refused. */
  POULTRY_FLOCK_NOT_ACTIVE: 'POULTRY_FLOCK_NOT_ACTIVE',
  /** A daily record already exists for that flock + calendar day. */
  POULTRY_DAILY_RECORD_DUPLICATE_DATE: 'POULTRY_DAILY_RECORD_DUPLICATE_DATE',
  /** A batch already has its seven daily records (Day 1…Day 7) — farm types share it. */
  DAILY_RECORD_LIMIT_REACHED: 'DAILY_RECORD_LIMIT_REACHED',
  /** Farms take veterinarians only through the join code / QR, never by direct add. */
  FARM_VETERINARIAN_REQUIRES_JOIN_CODE: 'FARM_VETERINARIAN_REQUIRES_JOIN_CODE',
  /** Admin poultry supervision: the farm already has its supervising veterinarian (change it instead). */
  FARM_ALREADY_SUPERVISED: 'FARM_ALREADY_SUPERVISED',
  /** Admin poultry supervision: the vet already holds another active role in that farm (e.g. owner / staff). */
  FARM_MEMBER_HAS_OTHER_ROLE: 'FARM_MEMBER_HAS_OTHER_ROLE',
  /** Admin poultry supervision: the membership is not a current vet ↔ poultry farm link. */
  POULTRY_SUPERVISION_LINK_NOT_FOUND: 'POULTRY_SUPERVISION_LINK_NOT_FOUND',

  // --- Sheep & Cattle Farms ---
  /** The sheep batch is CLOSED — updates are refused. */
  SHEEP_BATCH_NOT_ACTIVE: 'SHEEP_BATCH_NOT_ACTIVE',
  /** A daily record already exists for that sheep batch + calendar day. */
  SHEEP_DAILY_RECORD_DUPLICATE_DATE: 'SHEEP_DAILY_RECORD_DUPLICATE_DATE',
  /** The cattle batch is CLOSED — updates are refused. */
  CATTLE_BATCH_NOT_ACTIVE: 'CATTLE_BATCH_NOT_ACTIVE',
  /** A daily record already exists for that cattle batch + calendar day. */
  CATTLE_DAILY_RECORD_DUPLICATE_DATE: 'CATTLE_DAILY_RECORD_DUPLICATE_DATE',

  // --- Farm subscription (Poultry Farm Approval & Subscription module) ---
  /** Subscription dates are missing/invalid (end not after start). */
  INVALID_SUBSCRIPTION_DATES: 'INVALID_SUBSCRIPTION_DATES',
  /** A renewal request requires the subscription to currently be EXPIRED. */
  SUBSCRIPTION_NOT_EXPIRED: 'SUBSCRIPTION_NOT_EXPIRED',
  /** An open (PENDING) renewal request already exists for this farm. */
  RENEWAL_REQUEST_ALREADY_PENDING: 'RENEWAL_REQUEST_ALREADY_PENDING',
  /** Approve/reject attempted on a renewal request that is not PENDING. */
  RENEWAL_REQUEST_NOT_PENDING: 'RENEWAL_REQUEST_NOT_PENDING',
  /** Farm operations are restricted — the subscription is EXPIRED or NOT_STARTED. */
  FARM_SUBSCRIPTION_NOT_ACTIVE: 'FARM_SUBSCRIPTION_NOT_ACTIVE',
  /** A clinic / veterinary office whose subscription EXPIRED cannot operate until renewed. */
  ORGANIZATION_SUBSCRIPTION_EXPIRED: 'ORGANIZATION_SUBSCRIPTION_EXPIRED',
  /** The license number / license images are immutable once the organization was approved. */
  ORGANIZATION_LICENSE_LOCKED: 'ORGANIZATION_LICENSE_LOCKED',
  /** A clinic / office / farm registration was submitted without accepting its terms. */
  TERMS_NOT_ACCEPTED: 'TERMS_NOT_ACCEPTED',
  /** The accepted terms version is not the current one — show the current terms again. */
  TERMS_VERSION_OUTDATED: 'TERMS_VERSION_OUTDATED',

  // --- Animal publications / lifecycle (Phase 7) ---
  /** A moderation action was attempted on a publication that is not PENDING. */
  PUBLICATION_NOT_PENDING: 'PUBLICATION_NOT_PENDING',
  /** An open (PENDING) publication of this kind already exists for the animal. */
  PUBLICATION_ALREADY_OPEN: 'PUBLICATION_ALREADY_OPEN',
  /** Outcome (FOUND / ADOPTED / CLOSED) only applies to an APPROVED listing. */
  PUBLICATION_NOT_APPROVED: 'PUBLICATION_NOT_APPROVED',
  /** A FOUND / ADOPTED / CLOSED listing no longer accepts requests or reports. */
  PUBLICATION_RESOLVED: 'PUBLICATION_RESOLVED',

  // --- Veterinary store & products (Phase 10) ---
  /** A stock adjustment would take the product's stock below zero. */
  INSUFFICIENT_STOCK: 'INSUFFICIENT_STOCK',

  // --- Organization stores (Clinic Store / Veterinary Office Store) ---
  /** The product is inactive, hidden or unpriced — it cannot be added / ordered. */
  PRODUCT_NOT_PURCHASABLE: 'PRODUCT_NOT_PURCHASABLE',
  /** A cart / order holds one currency; a product priced in another must be ordered separately. */
  STORE_CART_CURRENCY_MISMATCH: 'STORE_CART_CURRENCY_MISMATCH',
  /** The requested order status change is not allowed from the current status / for this side. */
  ORDER_INVALID_TRANSITION: 'ORDER_INVALID_TRANSITION',
  /** The Admin has turned this clinic's store off — no browsing / cart / checkout. */
  STORE_DISABLED: 'STORE_DISABLED',
  /** The seller has paused new orders — browsing still works, adding / ordering does not. */
  STORE_ORDERS_DISABLED: 'STORE_ORDERS_DISABLED',

  // --- Consultations & inquiries (Phase 13) ---
  /** The consultation / inquiry is CLOSED, or the sender has been blocked. */
  THREAD_NOT_WRITABLE: 'THREAD_NOT_WRITABLE',

  // --- Content management (Phase 14) ---
  /** Uploaded / declared file is larger than the allowed maximum. */
  FILE_TOO_LARGE: 'FILE_TOO_LARGE',
  /** File MIME type is not on the allow-list for its kind. */
  UNSUPPORTED_FILE_TYPE: 'UNSUPPORTED_FILE_TYPE',
  /** A storage key was submitted that the server did not issue for this content. */
  STORAGE_KEY_MISMATCH: 'STORAGE_KEY_MISMATCH',
  /** No object exists at the storage key being registered. */
  STORAGE_OBJECT_MISSING: 'STORAGE_OBJECT_MISSING',

  // --- Advertisements ---
  /**
   * `POST /admin/ads/:id/activate` refused: the campaign is deleted, or none of
   * its slides has a registered image yet (nothing renderable). `details[0].rule`
   * is `NO_IMAGED_SLIDE` or `CAMPAIGN_DELETED`.
   */
  AD_CAMPAIGN_NOT_ACTIVATABLE: 'AD_CAMPAIGN_NOT_ACTIVATABLE',

  // --- Admin user management ---
  /**
   * `DELETE /admin/users/:id` refused (409). `details[0].rule` is
   * `PROTECTED_ACCOUNT`, `ADMIN_ACCOUNT` or `OWNS_ORGANIZATIONS`; the message
   * names the exact reason (e.g. which organizations must be transferred).
   */
  USER_DELETE_BLOCKED: 'USER_DELETE_BLOCKED',
  /**
   * `DELETE /admin/organizations/:id/permanent` refused (409). `details[0].rule`
   * is `TYPE_NOT_PURGEABLE`, `NOT_DELETED`, `HOLDS_PET_OWNER_RECORDS` or
   * `HOLDS_CLINIC_RELATIONSHIPS` (a farm clinics keep as a field) or
   * `HOLDS_FINANCIAL_LEDGER` (client account entries are never erased).
   */
  ORGANIZATION_PURGE_BLOCKED: 'ORGANIZATION_PURGE_BLOCKED',

  // --- Notifications & FCM (Phase 15) ---
  /** Admin broadcast would target more users than the synchronous limit allows. */
  BROADCAST_TOO_LARGE: 'BROADCAST_TOO_LARGE',

  // --- Organization directory & engagement (Clinic Details) ---
  /** A gallery upload would exceed the per-organization photo cap. */
  GALLERY_LIMIT_EXCEEDED: 'GALLERY_LIMIT_EXCEEDED',
  /** A license-document upload would exceed the per-organization document cap. */
  LICENSE_DOCUMENT_LIMIT_EXCEEDED: 'LICENSE_DOCUMENT_LIMIT_EXCEEDED',

  // --- Poultry Markets (trader registration / offers / exchange rates) ---
  /** Market-only action requires an APPROVED trader account. */
  TRADER_APPROVAL_REQUIRED: 'TRADER_APPROVAL_REQUIRED',
  /** The trader's activation period has ended — market access is blocked until renewed. */
  TRADER_SUBSCRIPTION_EXPIRED: 'TRADER_SUBSCRIPTION_EXPIRED',
  /** Markets & Exchanges need an eligible merchant account or poultry farm — the caller has neither. */
  MARKET_ACCOUNT_REQUIRED: 'MARKET_ACCOUNT_REQUIRED',

  // --- Clinic appointments (Pet Owner ↔ Clinic booking) ---
  /** A lifecycle action was attempted from a status that does not allow it. */
  CLINIC_APPOINTMENT_INVALID_TRANSITION: 'CLINIC_APPOINTMENT_INVALID_TRANSITION',
  /** The requested / proposed appointment date-time is not in the future. */
  CLINIC_APPOINTMENT_IN_PAST: 'CLINIC_APPOINTMENT_IN_PAST',

  // --- Clinic records ---
  /** A shared vaccination / reminder may only be changed by the clinic that created it. */
  CLINIC_RECORD_NOT_OWNED: 'CLINIC_RECORD_NOT_OWNED',

  // --- Veterinary Services marketplace ---
  /** Moderation transition attempted on a listing / request that is not PENDING. */
  VET_SERVICE_NOT_PENDING: 'VET_SERVICE_NOT_PENDING',
  /** Accept / reject attempted on an offer / listing-request that is not PENDING. */
  VET_SERVICE_ENGAGEMENT_NOT_PENDING: 'VET_SERVICE_ENGAGEMENT_NOT_PENDING',
  /** Offer / request submitted against a listing / request that is not APPROVED + open. */
  VET_SERVICE_NOT_OPEN: 'VET_SERVICE_NOT_OPEN',
  /** An uploaded image storage key is missing / oversized / wrong type / wrong prefix. */
  VET_SERVICE_IMAGE_INVALID: 'VET_SERVICE_IMAGE_INVALID',
  /** A message was sent to a CLOSED marketplace deal conversation. */
  CONVERSATION_CLOSED: 'CONVERSATION_CLOSED',
  /** 403 — a direct message between users where one has blocked the other. */
  USER_BLOCKED: 'USER_BLOCKED',

  // --- Veterinarian Jobs / Careers ---
  /** Moderation transition attempted on a job offer / seeker profile that is not PENDING. */
  VET_JOB_NOT_PENDING: 'VET_JOB_NOT_PENDING',
  /** A job offer is not APPROVED + open for applications (closed, past deadline, or unapproved). */
  VET_JOB_NOT_OPEN: 'VET_JOB_NOT_OPEN',
  /** The caller already has an application on this job offer. */
  VET_JOB_ALREADY_APPLIED: 'VET_JOB_ALREADY_APPLIED',
  /** Accept / reject attempted on an application that is not PENDING. */
  VET_JOB_APPLICATION_NOT_PENDING: 'VET_JOB_APPLICATION_NOT_PENDING',
  /** An uploaded attachment storage key is missing / oversized / wrong type / wrong prefix. */
  VET_JOB_ATTACHMENT_INVALID: 'VET_JOB_ATTACHMENT_INVALID',

  // --- Veterinarian Courses & Seminars ---
  /** Moderation transition attempted on a course / seminar / workshop that is not PENDING. */
  VET_COURSE_NOT_PENDING: 'VET_COURSE_NOT_PENDING',
  /** A course is not APPROVED + open for registration (cancelled, past deadline, or unapproved). */
  VET_COURSE_NOT_OPEN: 'VET_COURSE_NOT_OPEN',
  /** The caller is already registered for this course. */
  VET_COURSE_ALREADY_REGISTERED: 'VET_COURSE_ALREADY_REGISTERED',
  /** The course has reached its registration capacity. */
  VET_COURSE_CAPACITY_FULL: 'VET_COURSE_CAPACITY_FULL',
  /** An uploaded cover image storage key is missing / oversized / wrong type / wrong prefix. */
  VET_COURSE_IMAGE_INVALID: 'VET_COURSE_IMAGE_INVALID',
  /** Approve / reject attempted on a course registration that is no longer PENDING. */
  VET_COURSE_REGISTRATION_NOT_PENDING: 'VET_COURSE_REGISTRATION_NOT_PENDING',

  // --- Veterinary Syndicates / Unions ---
  /** A subordinate syndicate's `parentOrganizationId` does not point at a valid main syndicate. */
  SYNDICATE_PARENT_INVALID: 'SYNDICATE_PARENT_INVALID',
  /** Moderation-like transition attempted on a submission that is not PENDING / already CLOSED. */
  SYNDICATE_SUBMISSION_NOT_PENDING: 'SYNDICATE_SUBMISSION_NOT_PENDING',
  /** An uploaded attachment storage key is missing / oversized / wrong type / wrong prefix. */
  SYNDICATE_ATTACHMENT_INVALID: 'SYNDICATE_ATTACHMENT_INVALID',
  /** More than the allowed number of attachments were submitted. */
  SYNDICATE_TOO_MANY_ATTACHMENTS: 'SYNDICATE_TOO_MANY_ATTACHMENTS',
  /** The caller already holds an ACTIVE registration with this syndicate. */
  SYNDICATE_ALREADY_REGISTERED: 'SYNDICATE_ALREADY_REGISTERED',
  /** "Message all members" on a syndicate with no registered members. */
  SYNDICATE_NO_MEMBERS: 'SYNDICATE_NO_MEMBERS',
  /** A main syndicate cannot be deleted while it still has active branches. */
  SYNDICATE_HAS_BRANCHES: 'SYNDICATE_HAS_BRANCHES',
  /** The admin switched the Veterinary Syndicate section off (browse / join / submit closed). */
  SYNDICATE_SECTION_DISABLED: 'SYNDICATE_SECTION_DISABLED',
  /** Approve / reject on a market advertisement that is no longer PENDING. */
  MARKET_OFFER_NOT_PENDING: 'MARKET_OFFER_NOT_PENDING',

  // --- Clinic Dashboard V36: breeders / fields ---
  /** The account / farm already has a relationship with this clinic (the existing one is in `details`). */
  CLINIC_CLIENT_ALREADY_EXISTS: 'CLINIC_CLIENT_ALREADY_EXISTS',
  /** The action does not fit the relationship's current link status (e.g. accept a non-pending link). */
  CLINIC_CLIENT_INVALID_STATE: 'CLINIC_CLIENT_INVALID_STATE',
  /** An archived relationship takes no new action until restored. */
  CLINIC_CLIENT_ARCHIVED: 'CLINIC_CLIENT_ARCHIVED',
  /** The client left — only a new link request (accepted by them) brings it back. */
  CLINIC_CLIENT_LEFT: 'CLINIC_CLIENT_LEFT',
  /** The clinic cannot add itself / one of its own members, or a non-active farm. */
  CLINIC_CLIENT_TARGET_INVALID: 'CLINIC_CLIENT_TARGET_INVALID',
  /** "إدارة الحقل": the farm owner has not allowed this clinic to manage the field. */
  CLINIC_FIELD_MANAGE_NOT_ALLOWED: 'CLINIC_FIELD_MANAGE_NOT_ALLOWED',

  // --- Clinic Dashboard V36 Part 2: breeder / field medical records ---
  /** The record changed since the client read it (`expectedVersion` mismatch) — reload and retry. */
  CLINIC_RECORD_VERSION_CONFLICT: 'CLINIC_RECORD_VERSION_CONFLICT',
  /** The herd link does not point at one of this client's own "animals" records. */
  CLINIC_RECORD_ANIMAL_INVALID: 'CLINIC_RECORD_ANIMAL_INVALID',

  // --- Client accounts, debt ledger & collections ---
  /** A payment larger than the outstanding balance (the design: "لا يتجاوز الدين الحالي"). */
  CLIENT_ACCOUNT_OVERPAYMENT: 'CLIENT_ACCOUNT_OVERPAYMENT',
  /** The relationship takes no new debt (archived, left, or a field invitation never accepted). */
  CLIENT_ACCOUNT_CLOSED: 'CLIENT_ACCOUNT_CLOSED',
  /** The entry was already reversed, or is itself a reversal. */
  CLIENT_ACCOUNT_ALREADY_REVERSED: 'CLIENT_ACCOUNT_ALREADY_REVERSED',
  /** Reversing this charge would make the balance negative — reverse the payments first. */
  CLIENT_ACCOUNT_REVERSAL_BLOCKED: 'CLIENT_ACCOUNT_REVERSAL_BLOCKED',
  /** The idempotency `requestId` was already used for a different operation. */
  CLIENT_ACCOUNT_REQUEST_REUSED: 'CLIENT_ACCOUNT_REQUEST_REUSED',
  /** The entry belongs to a sales receipt / return — correct it with a return, not a reversal. */
  CLIENT_ACCOUNT_ENTRY_SOURCED: 'CLIENT_ACCOUNT_ENTRY_SOURCED',

  // --- Inventory, sales receipts & returns ---
  /** Not enough stock in the batch (or the batch is gone) for this quantity. */
  INVENTORY_INSUFFICIENT_STOCK: 'INVENTORY_INSUFFICIENT_STOCK',
  /** The batch is past its expiry date — it cannot be sold or restocked. */
  INVENTORY_BATCH_EXPIRED: 'INVENTORY_BATCH_EXPIRED',
  /** The item is archived — restore it first. */
  INVENTORY_ITEM_ARCHIVED: 'INVENTORY_ITEM_ARCHIVED',
  /** Permanent delete needs an archived item. */
  INVENTORY_ITEM_NOT_ARCHIVED: 'INVENTORY_ITEM_NOT_ARCHIVED',
  /** The barcode already names another item (different name / unit). */
  INVENTORY_BARCODE_TAKEN: 'INVENTORY_BARCODE_TAKEN',
  /** That batch number already exists for this item. */
  INVENTORY_BATCH_EXISTS: 'INVENTORY_BATCH_EXISTS',
  /** The item was changed since it was read (`expectedVersion` mismatch). */
  INVENTORY_VERSION_CONFLICT: 'INVENTORY_VERSION_CONFLICT',
  /** A debt (partial / credit sale) needs a named, active client. */
  SALE_DEBT_NEEDS_CLIENT: 'SALE_DEBT_NEEDS_CLIENT',
  /** The paid amount is negative or above the total. */
  SALE_PAID_INVALID: 'SALE_PAID_INVALID',
  /** The idempotency `requestId` was already used for a different receipt / return. */
  SALE_REQUEST_REUSED: 'SALE_REQUEST_REUSED',
  /** A return quantity above what is still returnable on that line. */
  SALE_RETURN_EXCEEDS: 'SALE_RETURN_EXCEEDS',
  /** The receipt was voided (deleted / corrected) — it takes no return, edit or second void. */
  SALE_RECEIPT_VOIDED: 'SALE_RECEIPT_VOIDED',
  /** A receipt with returns cannot be corrected (void it instead, or keep the returns). */
  SALE_RECEIPT_HAS_RETURNS: 'SALE_RECEIPT_HAS_RETURNS',
  /** The supplier is archived — restore it before a new purchase or payment. */
  SUPPLIER_ARCHIVED: 'SUPPLIER_ARCHIVED',
  /** A supplier payment above what the organization still owes that supplier. */
  SUPPLIER_OVERPAYMENT: 'SUPPLIER_OVERPAYMENT',
  /** The paid amount of a purchase is outside 0 … total. */
  PURCHASE_PAID_INVALID: 'PURCHASE_PAID_INVALID',
  /** A purchase-return quantity above what is still returnable on that line. */
  PURCHASE_RETURN_EXCEEDS: 'PURCHASE_RETURN_EXCEEDS',
  /** A batch number already exists for the item with a different expiry date. */
  PURCHASE_BATCH_EXPIRY_MISMATCH: 'PURCHASE_BATCH_EXPIRY_MISMATCH',
  /** A finance request id reused with different content (purchase, payment, expense). */
  FINANCE_REQUEST_REUSED: 'FINANCE_REQUEST_REUSED',
  /** The chosen dose regimen is not reviewed / complete, or not for this mode. */
  DOSE_RULE_NOT_USABLE: 'DOSE_RULE_NOT_USABLE',
  /** The chosen batch has expired — the calculation is blocked ("الحساب محجوب"). */
  DOSE_BATCH_EXPIRED: 'DOSE_BATCH_EXPIRED',
  /** The calculation inputs are missing or impossible (details[0].rule = the reason). */
  DOSE_INPUT_INVALID: 'DOSE_INPUT_INVALID',

  // --- Clinic posts (V36 "إدارة المنشورات") ---
  /** A post needs a title, text or at least one attachment. */
  ORGANIZATION_POST_EMPTY: 'ORGANIZATION_POST_EMPTY',
  /** More than 8 attachments, or the same one twice. */
  ORGANIZATION_POST_MEDIA_INVALID: 'ORGANIZATION_POST_MEDIA_INVALID',
  /** Only a published post can be pinned. */
  ORGANIZATION_POST_NOT_PUBLISHED: 'ORGANIZATION_POST_NOT_PUBLISHED',
  /** Only a top-level comment can be replied to (one level of replies). */
  ORGANIZATION_POST_COMMENT_NOT_REPLYABLE: 'ORGANIZATION_POST_COMMENT_NOT_REPLYABLE',
} as const;

export type ErrorCodeValue = (typeof ErrorCode)[keyof typeof ErrorCode];
