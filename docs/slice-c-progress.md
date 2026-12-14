# Slice C — progress (org tools: dose calculator, activity log, office journal, office dates/notes, receipt template)

Last updated: 2026-12-14 (session 2 — implementation complete, nothing committed)

## Design references (primary UI authority)

`~/Downloads/Baytari_Final_All (2)/`

| File                                                                         | Interface                   | Slice C parts                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `01 … لوحة تحكم العيادة - V36`                                               | Clinic Dashboard            | حاسبة الجرعات (individual / group / dilution / history), item "المعلومات الدوائية والجرعات", سجل النشاط, إعدادات الوصل                                                                                                                         |
| `02 … لوحة تحكم المكتب البيطري - V47`                                        | Veterinary Office Dashboard | السجلات (`recordsPage`), customer المواعيد والتذكيرات / الملاحظات (`extraForm`, `extraRecords`), `datesNext` in the alerts centre, إعدادات الوصل (`receiptTemplates`), سجل النشاط. Spec: **"لا حاسبة جرعات"** — no dose calculator for offices |
| `05 … واجهة زبون المكتب - V17`, `03 … المربي - V18`, `04 … صاحب الحقل - V12` | Client views                | the receipt the client sees uses the seller's template / colours / logo                                                                                                                                                                        |

## Git state at session start (2026-12-14)

- `server` (branch `main`, HEAD `2aee785`): uncommitted slice C work — modified `inventory.service.ts`, `sales.types.ts`, `sales.repository.ts`, `sales.schemas.ts`, `error-codes.ts`; untracked migration `20261215010000_slice_c_tools.ts`, `src/modules/org-tools/`, `src/modules/sales/domain/dose.ts`.
- `mobile` (branch `main`, HEAD `bc44d2b`): clean.
- DB: `bytari_test` has `20261215010000_slice_c_tools` applied; dev `bytari` stops at `20261214010000` (slice B).

## Verified as done before this session (read against the code, tsc clean)

- Migration `20261215010000_slice_c_tools` (item dose columns, `dose_calculations` immutable, `org_receipt_settings`, `office_customer_entries`, audit-log org index, permissions `org.activity.read` / `receipt.settings.manage`).
- `sales/domain/dose.ts` (self-contained validation + computation + dilution).
- Item create/update accept `dose`; `ItemDTO.dose` with per-rule `issue` / `usable`.
- `modules/org-tools`: constants, types, repository, `OrgToolsService` (save/list calculations, receipt settings + logo, activity, office entries, upcoming dates).

### Corrections found during verification

- `dose_calculations` trigger refuses every DELETE → an organization purge would fail once a calculation exists. Fix: allow DELETE only inside the purge transaction (`SET LOCAL bytari.org_purge = 'on'`).

## This session — server (DONE, tested)

- `org-tools/presentation/{org-tools.schemas,org-tools.controller,org-tools.routes}.ts`, `org-tools/index.ts` (new).
  Routes under `/organizations/:id`: `GET|POST dose-calculations` (CLINIC, `inventory.item.read`),
  `GET receipt-settings` (any of sale.read / sale.create / client.account.read / receipt.settings.manage),
  `PUT receipt-settings` + `POST receipt-settings/logo-upload-url` (`receipt.settings.manage`),
  `GET activity` (`org.activity.read`), `GET office-dates`, `GET|POST office-customers/:clientId/entries`,
  `PATCH|DELETE …/entries/:entryId` (VETERINARY_OFFICE, `office.customer.read|manage`).
- `container.ts` (OrgToolsService, receipt theme → SalesService, office dates → FinanceReportService), `routes/index.ts`.
- `finance.routes.ts`: `anyOf` extracted to exported `createAnyOrgPermissionGuard` (reused by org-tools); `GET finance/journal` ("السجلات"); alerts also open to `office.customer.read`.
- `finance-report.repository.ts` `journal()` (UNION ALL of sales, sale returns, standalone client payments, purchases, purchase returns, supplier payments, expenses), `finance-report.service.ts` `journal()` (each kind filtered by its own read permission) + `dates` alert group (`TODAY` / `REMINDER_DUE` / `UPCOMING`), `finance.constants.ts` `JOURNAL_KINDS`, `finance.types.ts` (`JournalEntryDTO`, `AlertKind` DATE, `FinanceAlertsDTO.dates`), `finance.schemas.ts`, `finance.controller.ts`.
- `sales.service.ts` / `sales.controller.ts` / `sales.types.ts`: viewer receipts send `meta.paper` (the seller's theme).
- `organization-purge.service.ts`: `office_customer_entries` (before `clinic_clients`), `dose_calculations`, `org_receipt_settings.logo_key` media, `SET LOCAL bytari.org_purge`.
- Migration fix: trigger admits DELETE only under `bytari.org_purge` (re-applied on `bytari_test`).
- `organization-rbac.constants.ts`: **bug fixed** — `org.activity.read` / `receipt.settings.manage` were missing from the grantable list (supervisor grant 422).
- Activity rows get a read-time `subject` (item / supplier name, expense description).
- Lint fixes in `dose.ts` (`doseNumber` only strings / numbers), `sales.schemas.ts`, `org-tools.repository.ts`.
- Tests: `test/integration/org-tools-slice-c.test.ts` (10 tests).

## This session — mobile (DONE, tested)

Shared / data:

- `src/features/doseCalculator/dose.ts` — byte-identical copy of the server `dose.ts` (`cmp` verified after both were Prettier-formatted).
- `src/features/orgTools/{types,api,hooks,errors,useOrgToolsCaps,index}.ts`; `errors.ts` maps `DOSE_*` / `CLINIC_CLIENT_ARCHIVED`.
- `organizations/constants.ts`: `canViewActivity` / `canManageReceiptSettings`, permission group `org_tools` (clinic + office) + labels (ar/en/ku).
- Sales: item `dose` types, `PaperFrame({theme})` / `paperColors`, A5 print colours, `usePaperTheme`, `meta.paper` on the client's receipts.

Screens (routes `app/(app)/org-tools/[organizationId]/…`, builders in `constants/routes.ts`):

- `dose` — **DoseCalculatorScreen** (V36: hero, 4 tabs individual / group / dilution / saved, steps 1–3, info rows, warnings & withdrawal, result card, save with `clientRequestId`); clinics only (V47 "لا حاسبة جرعات").
- Item form (`sales/screens/ItemFormScreen.tsx`) — **DoseProfileEditor** (V36 "معلومات الدواء والجرعات": concentration + unit, up to 20 regimens, chips, details, reviewed checkbox, live `validateDoseRule` issue / "جاهز للحاسبة"); clinics only, offices never send `dose`.
- `activity` — **ActivityScreen** (person filter chips, action labels, subject + amounts).
- `receipt-settings` — **ReceiptSettingsScreen** (preset buttons, 4 `#RRGGBB` fields with swatches, receipt logo upload / back to org logo, live Paper preview).
- `journal` — **JournalScreen** ("السجلات", kind chips from `meta.kinds`, opens receipt / purchase / supplier / account / expenses).
- `dates` — **UpcomingDatesScreen**; `customer-entries?clientId&kind` — **OfficeCustomerEntriesScreen** + `EntryFormSheet` (full / quick, edit, delete with confirmation, reminder ≤ date, archived customer: no new appointment).
- Office customer profile: `appoint` / `notes` tiles now open the entries screen.
- Alerts centre: DATE group ("المواعيد القادمة"); `canViewAlerts` also for office `office.customer.read`.
- Dashboards: shared `OrgToolsTiles` group "الأدوات" in the Clinic and Veterinary Office home screens.
- i18n: namespace `orgTools` (ar full, en full typed against ar, ku partial with Arabic fallback) registered in `ar/en/ku index` + `i18n/index.ts`; finance `alertsCenter` date keys (ar/en).
- Tests: `src/features/orgTools/__tests__/orgTools.test.tsx` (17 tests); `officeCustomers.test.tsx` tile expectation updated for `appoint` / `notes`.

## Not implemented (documented limitations)

- The customer's own view of office dates (V47 "تظهر عند الزبون بعد الربط") — no viewer endpoint/screen in this slice.
- Kurdish (`ku`) copy for most of `orgTools` / new finance alert keys — falls back to Arabic by design.
- Dev DB `bytari` not migrated (only `bytari_test`); run `migrate latest` before using locally.

## Test results (2026-12-14)

- server `tsc --noEmit`: clean. ESLint on changed files: clean.
- `vitest run test/integration/org-tools-slice-c.test.ts`: 10/10 passed.
- `vitest run test/unit + finance-purchases-expenses + inventory-sales + admin-organization-permanent-delete + organization-supervisors + rbac + supervisors + supervisor-sections + client-accounts-design-pass`: 46 files, 364 tests passed.

- server full `npm test` (migrate latest on `bytari_test` + `vitest run`): 234 files, 1900/1900 passed.
- server `npm run lint`: 0 errors (warnings only in unrelated files). Prettier written on changed files.
- mobile `tsc --noEmit`: clean. `npm run lint`: 0 errors. Prettier check on changed files: clean.
- mobile full jest: 257 suites, 1650/1650 passed. `expo export --platform web`: built.
