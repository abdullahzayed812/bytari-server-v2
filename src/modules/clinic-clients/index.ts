export * from './domain/clinic-client.constants.js';
export * from './domain/clinic-client.sections.js';
export * from './domain/clinic-client.types.js';
export { ClinicClientRepository } from './infrastructure/clinic-client.repository.js';
export {
  ClinicClientService,
  type ClinicClientActor,
} from './application/clinic-client.service.js';
export {
  createMyClinicRelationsRouter,
  createOrgClinicClientRouter,
} from './presentation/clinic-client.routes.js';
export { createOfficeCustomerRouter } from './presentation/office-customer.routes.js';
export * from './domain/clinic-record.constants.js';
export * from './domain/clinic-record.types.js';
export { ClinicRecordRepository } from './infrastructure/clinic-record.repository.js';
export {
  ClinicRecordService,
  type ClinicRecordActor,
} from './application/clinic-record.service.js';
export {
  createMyClinicRecordsRouter,
  createOrgClinicRecordRouter,
} from './presentation/clinic-record.routes.js';
