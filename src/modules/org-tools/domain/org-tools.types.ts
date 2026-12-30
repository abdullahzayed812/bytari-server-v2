import type {
  DoseConcUnit,
  DoseInputs,
  DoseMode,
  DoseResult,
  DoseRule,
} from '../../sales/domain/dose.js';
import type { ReceiptCurrency } from '../../sales/domain/sales.constants.js';
import type { OfficeEntryKind, ReceiptColors, ReceiptTemplate } from './org-tools.constants.js';

export interface DoseCalculationRow {
  id: string;
  organization_id: string;
  item_id: string | null;
  batch_id: string | null;
  item_name: string;
  batch_no: string | null;
  expiry_date: string | null;
  mode: DoseMode;
  species: string;
  rule: DoseRule;
  concentration: string | null;
  conc_unit: DoseConcUnit | null;
  inputs: DoseInputs;
  result: DoseResult;
  created_by_name: string;
  client_request_id: string | null;
  created_at: Date;
}

export interface DoseCalculationDTO {
  id: string;
  itemId: string | null;
  itemName: string;
  batchNo: string | null;
  expiryDate: string | null;
  mode: DoseMode;
  species: string;
  rule: DoseRule;
  concentration: string | null;
  concUnit: DoseConcUnit | null;
  inputs: DoseInputs;
  result: DoseResult;
  createdByName: string;
  createdAt: string;
}

export interface ReceiptSettingsRow {
  organization_id: string;
  template: ReceiptTemplate;
  line_color: string;
  secondary_color: string;
  soft_color: string;
  bg_color: string;
  currency: ReceiptCurrency;
  logo_key: string | null;
  updated_at: Date;
}

export interface ReceiptSettingsDTO extends ReceiptColors {
  template: ReceiptTemplate;
  /** "عملة الوصل" — applied to new receipts (each receipt keeps its own). */
  currency: ReceiptCurrency;
  /** The custom receipt logo; null → the organization's own logo. */
  logoUrl: string | null;
  hasCustomLogo: boolean;
}

export interface ActivityRow {
  id: string;
  actor_user_id: string | null;
  actor_first_name: string | null;
  actor_last_name: string | null;
  action: string;
  entity_type: string;
  metadata: Record<string, unknown> | null;
  /** Item / supplier name or expense description, when the entity still exists. */
  subject: string | null;
  created_at: Date;
}

export interface ActivityDTO {
  id: string;
  actorUserId: string | null;
  actorName: string;
  /** The organization owner (vs a staff member / supervisor). */
  actorIsOwner: boolean;
  action: string;
  entityType: string;
  subject: string | null;
  details: Record<string, string | number>;
  createdAt: string;
}

export interface ActivityActorDTO {
  userId: string;
  name: string;
  isOwner: boolean;
}

export interface OfficeEntryRow {
  id: string;
  organization_id: string;
  client_id: string;
  kind: OfficeEntryKind;
  quick: boolean;
  title: string;
  details: string | null;
  entry_date: string;
  entry_time: string | null;
  reminder_date: string | null;
  created_by_name: string;
  created_at: Date;
  updated_at: Date;
  client_name?: string;
}

export interface OfficeEntryDTO {
  id: string;
  clientId: string;
  /** Only on the organization-wide "المواعيد والتذكيرات" list. */
  clientName?: string;
  kind: OfficeEntryKind;
  quick: boolean;
  title: string;
  details: string | null;
  date: string;
  time: string | null;
  reminderDate: string | null;
  /** DATE only: the reminder day has come (reminder ≤ today ≤ date). */
  reminderDue: boolean;
  createdByName: string;
  createdAt: string;
  updatedAt: string;
}
