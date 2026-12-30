import type { RequestHandler } from 'express';
import type { Knex } from 'knex';
import type { Logger } from 'pino';
import type { AppConfig } from './config/index.js';
import { InMemoryEventBus, type EventBus } from './shared/events/index.js';

import { AuditRepository } from './modules/audit/audit.repository.js';
import { AuditService } from './modules/audit/audit.service.js';
import { PermissionRepository } from './modules/rbac/permission.repository.js';
import { RoleRepository } from './modules/rbac/role.repository.js';
import { RbacService } from './modules/rbac/rbac.service.js';
import { AuthorizationService } from './modules/authorization/authorization.service.js';
import {
  createAuthorizationMiddleware,
  type AuthorizationMiddleware,
} from './modules/authorization/authorization.middleware.js';
import { UserRepository } from './modules/users/user.repository.js';
import { UserService } from './modules/users/user.service.js';
import { UserDeletionService } from './modules/users/user-deletion.service.js';
import { RefreshSessionRepository } from './modules/auth/refresh-session.repository.js';
import { RefreshSessionService } from './modules/auth/refresh-session.service.js';
import { PasswordService } from './modules/auth/password.service.js';
import { TokenService } from './modules/auth/token.service.js';
import { EmailVerificationRepository } from './modules/auth/email-verification.repository.js';
import { EmailVerificationService } from './modules/auth/email-verification.service.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createAuthenticate } from './modules/auth/authenticate.middleware.js';
import { VeterinarianRepository } from './modules/veterinarians/veterinarian.repository.js';
import { VeterinarianDocumentRepository } from './modules/veterinarians/veterinarian-document.repository.js';
import { VeterinarianService } from './modules/veterinarians/veterinarian.service.js';
import { SupervisorRepository } from './modules/supervisors/supervisor.repository.js';
import { SupervisorService } from './modules/supervisors/supervisor.service.js';
import { OrganizationRepository } from './modules/organizations/infrastructure/organization.repository.js';
import { MembershipRepository } from './modules/organizations/infrastructure/membership.repository.js';
import { OrganizationRbacRepository } from './modules/organizations/infrastructure/organization-rbac.repository.js';
import { OrganizationFollowRepository } from './modules/organizations/infrastructure/organization-follow.repository.js';
import { OrganizationLikeRepository } from './modules/organizations/infrastructure/organization-like.repository.js';
import { OrganizationReviewRepository } from './modules/organizations/infrastructure/organization-review.repository.js';
import { OrganizationService } from './modules/organizations/application/organization.service.js';
import { OrganizationPurgeService } from './modules/organizations/application/organization-purge.service.js';
import { MembershipService } from './modules/organizations/application/membership.service.js';
import { OrganizationSupervisorService } from './modules/organizations/application/organization-supervisor.service.js';
import { OrganizationEngagementService } from './modules/organizations/application/organization-engagement.service.js';
import { OrganizationBroadcastService } from './modules/organizations/application/organization-broadcast.service.js';
import { AnimalRepository } from './modules/animals/infrastructure/animal.repository.js';
import { AnimalOwnershipRepository } from './modules/animals/infrastructure/animal-ownership.repository.js';
import { AnimalPublicationRepository } from './modules/animals/infrastructure/animal-publication.repository.js';
import { PublicationInteractionRepository } from './modules/animals/infrastructure/publication-interaction.repository.js';
import { AnimalTransferRequestRepository } from './modules/animals/infrastructure/animal-transfer-request.repository.js';
import { AnimalService } from './modules/animals/application/animal.service.js';
import { AnimalOwnershipService } from './modules/animals/application/animal-ownership.service.js';
import { AnimalPublicationService } from './modules/animals/application/animal-publication.service.js';
import { PublicationInteractionService } from './modules/animals/application/publication-interaction.service.js';
import { AnimalTransferRequestService } from './modules/animals/application/animal-transfer-request.service.js';
import { ClinicAppointmentRepository } from './modules/clinic-appointments/infrastructure/clinic-appointment.repository.js';
import { ClinicAppointmentService } from './modules/clinic-appointments/application/clinic-appointment.service.js';
import { ClinicClientRepository } from './modules/clinic-clients/infrastructure/clinic-client.repository.js';
import { ClinicClientService } from './modules/clinic-clients/application/clinic-client.service.js';
import { ClinicRecordRepository } from './modules/clinic-clients/infrastructure/clinic-record.repository.js';
import { ClinicRecordService } from './modules/clinic-clients/application/clinic-record.service.js';
import { ClientAccountRepository } from './modules/client-accounts/infrastructure/client-account.repository.js';
import { ClientAccountService } from './modules/client-accounts/application/client-account.service.js';
import { ClientAccountDueNotifier } from './modules/client-accounts/application/client-account-due-notifier.js';
import { InventoryService, SalesRepository, SalesService } from './modules/sales/index.js';
import {
  FinanceReportRepository,
  FinanceReportService,
  FinanceRepository,
  FinanceService,
} from './modules/finance/index.js';
import { OrgToolsRepository, OrgToolsService } from './modules/org-tools/index.js';
import {
  OrganizationPostRepository,
  OrganizationPostService,
} from './modules/organization-posts/index.js';
import { ClinicPetRepository } from './modules/veterinary-care/infrastructure/clinic-pet.repository.js';
import { MedicalRecordRepository } from './modules/veterinary-care/infrastructure/medical-record.repository.js';
import { VaccinationRepository } from './modules/veterinary-care/infrastructure/vaccination.repository.js';
import { ClinicPetService } from './modules/veterinary-care/application/clinic-pet.service.js';
import { MedicalRecordService } from './modules/veterinary-care/application/medical-record.service.js';
import { VaccinationService } from './modules/veterinary-care/application/vaccination.service.js';
import { MedicalHistoryService } from './modules/veterinary-care/application/medical-history.service.js';
import { ClinicDashboardRepository } from './modules/veterinary-care/infrastructure/clinic-dashboard.repository.js';
import { OrganizationOperabilityService } from './modules/organizations/application/organization-operability.service.js';
import { ClinicDashboardService } from './modules/veterinary-care/application/clinic-dashboard.service.js';
import { MedicalAttachments } from './modules/veterinary-care/application/medical-attachments.js';
import { AnimalReminderService } from './modules/veterinary-care/application/animal-reminder.service.js';
import { AnimalReminderRepository } from './modules/veterinary-care/infrastructure/animal-reminder.repository.js';
import { ClinicNameLookup } from './modules/veterinary-care/infrastructure/clinic-name.lookup.js';
import { QuickReviewTemplateService } from './modules/veterinary-care/application/quick-review-template.service.js';
import { QuickReviewTemplateRepository } from './modules/veterinary-care/infrastructure/quick-review-template.repository.js';
import { FarmDetailsRepository } from './modules/farms/infrastructure/farm-details.repository.js';
import { PoultryFlockRepository } from './modules/farms/infrastructure/poultry-flock.repository.js';
import { FarmProfileRepository } from './modules/farms/infrastructure/farm-profile.repository.js';
import { FarmSubscriptionRenewalRepository } from './modules/farms/infrastructure/farm-subscription-renewal.repository.js';
import { PoultryDailyRecordRepository } from './modules/farms/infrastructure/poultry-daily-record.repository.js';
import { FarmExpenseRepository } from './modules/farms/infrastructure/farm-expense.repository.js';
import { PoultryHealthEventRepository } from './modules/farms/infrastructure/poultry-health-event.repository.js';
import { FarmAppointmentRepository } from './modules/farms/infrastructure/farm-appointment.repository.js';
import { PoultryCaseRepository } from './modules/farms/infrastructure/poultry-case.repository.js';
import { FarmJoinService } from './modules/farms/application/farm-join.service.js';
import { PoultrySupervisionRepository } from './modules/farms/infrastructure/poultry-supervision.repository.js';
import { PoultrySupervisionService } from './modules/farms/application/poultry-supervision.service.js';
import { PoultryFlockService } from './modules/farms/application/poultry-flock.service.js';
import { SubscriptionInfoService } from './modules/subscriptions/index.js';
import { FarmProfileService } from './modules/farms/application/farm-profile.service.js';
import { FarmSubscriptionService } from './modules/farms/application/farm-subscription.service.js';
import { PoultryDailyRecordService } from './modules/farms/application/poultry-daily-record.service.js';
import { FarmExpenseService } from './modules/farms/application/farm-expense.service.js';
import { PoultryHealthEventService } from './modules/farms/application/poultry-health-event.service.js';
import { FarmAppointmentService } from './modules/farms/application/farm-appointment.service.js';
import { PoultryCaseService } from './modules/farms/application/poultry-case.service.js';
import { SheepBatchRepository } from './modules/livestock/infrastructure/sheep-batch.repository.js';
import { SheepDailyRecordRepository } from './modules/livestock/infrastructure/sheep-daily-record.repository.js';
import { SheepHealthEventRepository } from './modules/livestock/infrastructure/sheep-health-event.repository.js';
import { SheepCaseRepository } from './modules/livestock/infrastructure/sheep-case.repository.js';
import { SheepBatchService } from './modules/livestock/application/sheep-batch.service.js';
import { SheepDailyRecordService } from './modules/livestock/application/sheep-daily-record.service.js';
import { SheepHealthEventService } from './modules/livestock/application/sheep-health-event.service.js';
import { SheepCaseService } from './modules/livestock/application/sheep-case.service.js';
import { CattleBatchRepository } from './modules/livestock/infrastructure/cattle-batch.repository.js';
import { CattleDailyRecordRepository } from './modules/livestock/infrastructure/cattle-daily-record.repository.js';
import { CattleHealthEventRepository } from './modules/livestock/infrastructure/cattle-health-event.repository.js';
import { CattleCaseRepository } from './modules/livestock/infrastructure/cattle-case.repository.js';
import { CattleBatchService } from './modules/livestock/application/cattle-batch.service.js';
import { CattleDailyRecordService } from './modules/livestock/application/cattle-daily-record.service.js';
import { CattleHealthEventService } from './modules/livestock/application/cattle-health-event.service.js';
import { CattleCaseService } from './modules/livestock/application/cattle-case.service.js';
import { VeterinaryStoreProductRepository } from './modules/veterinary-store/infrastructure/veterinary-store-product.repository.js';
import { VeterinaryStoreProductService } from './modules/veterinary-store/application/veterinary-store-product.service.js';
import { VeterinaryOfficeProductRepository } from './modules/veterinary-office/infrastructure/veterinary-office-product.repository.js';
import { VeterinaryOfficeProductService } from './modules/veterinary-office/application/veterinary-office-product.service.js';
import { VeterinaryOfficeDashboardService } from './modules/veterinary-office/application/veterinary-office-dashboard.service.js';
import { PetStoreCategoryRepository } from './modules/pet-owner-store/infrastructure/category.repository.js';
import { PetStoreProductRepository } from './modules/pet-owner-store/infrastructure/product.repository.js';
import { PetStoreCartRepository } from './modules/pet-owner-store/infrastructure/cart.repository.js';
import { PetStoreOrderRepository } from './modules/pet-owner-store/infrastructure/order.repository.js';
import { PetStoreCatalogService } from './modules/pet-owner-store/application/pet-owner-store-catalog.service.js';
import { PetStoreCartService } from './modules/pet-owner-store/application/pet-owner-store-cart.service.js';
import { PetStoreOrderService } from './modules/pet-owner-store/application/pet-owner-store-order.service.js';
import { PetStoreAdminService } from './modules/pet-owner-store/application/pet-owner-store-admin.service.js';
import { VeterinarianStoreCategoryRepository } from './modules/veterinarian-store/infrastructure/category.repository.js';
import { VeterinarianStoreProductRepository } from './modules/veterinarian-store/infrastructure/product.repository.js';
import { VeterinarianStoreCartRepository } from './modules/veterinarian-store/infrastructure/cart.repository.js';
import { VeterinarianStoreOrderRepository } from './modules/veterinarian-store/infrastructure/order.repository.js';
import { VeterinarianStoreCatalogService } from './modules/veterinarian-store/application/veterinarian-store-catalog.service.js';
import { VeterinarianStoreCartService } from './modules/veterinarian-store/application/veterinarian-store-cart.service.js';
import { VeterinarianStoreOrderService } from './modules/veterinarian-store/application/veterinarian-store-order.service.js';
import { OrganizationStoreCartRepository } from './modules/organization-store/infrastructure/organization-store-cart.repository.js';
import { OrganizationStoreOrderRepository } from './modules/organization-store/infrastructure/organization-store-order.repository.js';
import { OrganizationStoreCartService } from './modules/organization-store/application/organization-store-cart.service.js';
import { OrganizationStoreOrderService } from './modules/organization-store/application/organization-store-order.service.js';
import { VeterinarianStoreAdminService } from './modules/veterinarian-store/application/veterinarian-store-admin.service.js';
import { TraderRepository } from './modules/poultryMarket/infrastructure/trader.repository.js';
import { PoultryOfferRepository } from './modules/poultryMarket/infrastructure/poultry-offer.repository.js';
import { EggOfferRepository } from './modules/poultryMarket/infrastructure/egg-offer.repository.js';
import { HatcheryOfferRepository } from './modules/poultryMarket/infrastructure/hatchery-offer.repository.js';
import { ExchangeRateRepository } from './modules/poultryMarket/infrastructure/exchange-rate.repository.js';
import { PoultryMarketStatisticsRepository } from './modules/poultryMarket/infrastructure/poultry-market-statistics.repository.js';
import { TraderService } from './modules/poultryMarket/application/trader.service.js';
import { PoultryOfferService } from './modules/poultryMarket/application/poultry-offer.service.js';
import { EggOfferService } from './modules/poultryMarket/application/egg-offer.service.js';
import { HatcheryOfferService } from './modules/poultryMarket/application/hatchery-offer.service.js';
import { ExchangeRateService } from './modules/poultryMarket/application/exchange-rate.service.js';
import { PoultryMarketStatisticsService } from './modules/poultryMarket/application/poultry-market-statistics.service.js';
import { MarketAccessRepository } from './modules/poultryMarket/infrastructure/market-access.repository.js';
import { MarketAccessService } from './modules/poultryMarket/application/market-access.service.js';
import { ConversationRepository } from './modules/chat/infrastructure/conversation.repository.js';
import { MessageRepository } from './modules/chat/infrastructure/message.repository.js';
import { ChatAttachmentMedia } from './modules/chat/application/chat-attachment-media.js';
import { ChatService } from './modules/chat/application/chat.service.js';
import { ThreadRepository } from './modules/consultations/infrastructure/thread.repository.js';
import { AiSettingsRepository } from './modules/consultations/infrastructure/ai-settings.repository.js';
import { AiSettingsService } from './modules/consultations/application/ai-settings.service.js';
import { SupportThreadService } from './modules/consultations/application/support-thread.service.js';
import { ThreadAttachmentMedia } from './modules/consultations/application/thread-attachment-media.js';
import {
  VetServiceMedia,
  VetServiceListingRepository,
  VetServiceRequestRepository,
  VetServiceOfferRepository,
  VetServiceListingRequestRepository,
  VetServiceListingService,
  VetServiceRequestService,
  VetServiceOfferService,
  VetServiceListingRequestService,
} from './modules/vet-services/index.js';
import {
  VetJobMedia,
  VetJobOfferRepository,
  VetJobSeekerProfileRepository,
  VetJobApplicationRepository,
  VetJobOfferService,
  VetJobSeekerProfileService,
  VetJobApplicationService,
} from './modules/vet-jobs/index.js';
import {
  VetCourseMedia,
  VetCourseRepository,
  VetCourseRegistrationRepository,
  VetCourseService,
  VetCourseRegistrationService,
} from './modules/vet-courses/index.js';
import {
  SyndicateMedia,
  SyndicateDetailsRepository,
  SyndicateAnnouncementRepository,
  SyndicateSubmissionRepository,
  SyndicateService,
  SyndicateAnnouncementService,
  SyndicateSubmissionService,
  SyndicateRegistrationRepository,
  SyndicateMemberService,
  SyndicateServiceItemRepository,
  SyndicateServiceItems,
} from './modules/syndicates/index.js';
import { UserNameDirectory } from './modules/users/user-name-directory.js';
import { ChatRoomRepository, ChatRoomService } from './modules/chat-rooms/index.js';
import { ReportRepository, ReportService } from './modules/reports/index.js';
import {
  CONSULTATION_CONFIG,
  INQUIRY_CONFIG,
  SUPPORT_CONFIG,
} from './modules/consultations/application/thread.config.js';
import {
  NoopAiResponder,
  type AiResponderPort,
} from './modules/consultations/application/ai-responder.port.js';
import { RorkAiResponder } from './modules/consultations/infrastructure/rork-ai-responder.js';
import { SearchService } from './modules/search/search.service.js';
import type { NotificationReadPort } from './shared/events/notification-read.port.js';
import { createObjectStorage, StoragePrefix, type ObjectStorage } from './infra/storage/index.js';
import { ContentRepository } from './modules/content/infrastructure/content.repository.js';
import { ContentFileRepository } from './modules/content/infrastructure/content-file.repository.js';
import { CategoryRepository } from './modules/content/infrastructure/category.repository.js';
import { ContentEngagementRepository } from './modules/content/infrastructure/content-engagement.repository.js';
import { ContentCommentRepository } from './modules/content/infrastructure/content-comment.repository.js';
import { ContentRatingRepository } from './modules/content/infrastructure/content-rating.repository.js';
import { ContentService } from './modules/content/application/content.service.js';
import { CategoryService } from './modules/content/application/category.service.js';
import { TipRepository } from './modules/content/infrastructure/tip.repository.js';
import { TipEngagementRepository } from './modules/content/infrastructure/tip-engagement.repository.js';
import { TipService } from './modules/content/application/tip.service.js';
import {
  NewsRepository,
  NewsBookmarkRepository,
} from './modules/content/infrastructure/news.repository.js';
import { NewsService } from './modules/content/application/news.service.js';
import { AdCampaignRepository } from './modules/advertisements/infrastructure/ad-campaign.repository.js';
import { AdSlideRepository } from './modules/advertisements/infrastructure/ad-slide.repository.js';
import { AdvertisementService } from './modules/advertisements/application/advertisement.service.js';
import { HomeSectionImageRepository } from './modules/home-sections/infrastructure/home-section-image.repository.js';
import { HomeSectionImageService } from './modules/home-sections/application/home-section-image.service.js';
import { SectionVisibilityRepository } from './modules/home-sections/infrastructure/section-visibility.repository.js';
import { SectionVisibilityService } from './modules/home-sections/application/section-visibility.service.js';
import { FeaturedOrganizationRepository } from './modules/home-sections/infrastructure/featured-organization.repository.js';
import { FeaturedOrganizationService } from './modules/home-sections/application/featured-organization.service.js';
import {
  createPushProvider,
  PushNotificationService,
  type PushNotificationProvider,
} from './infra/push/index.js';
import { createEmailProvider, EmailService, type EmailProvider } from './infra/email/index.js';
import { NotificationRepository } from './modules/notifications/infrastructure/notification.repository.js';
import { DeviceTokenRepository } from './modules/notifications/infrastructure/device-token.repository.js';
import { PreferenceRepository } from './modules/notifications/infrastructure/preference.repository.js';
import { NotificationPolicy } from './modules/notifications/domain/notification.policy.js';
import { NotificationService } from './modules/notifications/application/notification.service.js';
import { NotificationVideoLinkService } from './modules/notifications/application/notification-video-link.service.js';
import { NotificationVideoLinkRepository } from './modules/notifications/infrastructure/notification-video-link.repository.js';
import { VeterinarianApprovalEmailHandler } from './modules/veterinarians/veterinarian-approval-email.handler.js';
import { NotificationEventHandler } from './modules/notifications/application/notification-event-handler.js';
import { NotificationRecipientRepository } from './modules/notifications/infrastructure/recipient.repository.js';
import { SubscriptionExpiryNotifier } from './modules/notifications/application/subscription-expiry-notifier.js';
import { VaccinationDueNotifier } from './modules/notifications/application/vaccination-due-notifier.js';
import { FarmAppointmentDueNotifier } from './modules/notifications/application/farm-appointment-due-notifier.js';
import { AdminDashboardService } from './modules/admin-dashboard/application/admin-dashboard.service.js';
import { AdminDashboardSeenRepository } from './modules/admin-dashboard/infrastructure/admin-dashboard-seen.repository.js';

export interface ContainerDeps {
  db: Knex;
  config: AppConfig;
  logger: Logger;
  eventBus?: EventBus;
  /**
   * AI reply generator for consultations / inquiries. Defaults to
   * {@link RorkAiResponder} when `config.ai.enabled` (Rork toolkit v2, needs
   * AI_TOOLKIT_API_KEY), else {@link NoopAiResponder}. Tests inject a stub.
   */
  aiResponder?: AiResponderPort;
  /**
   * Object storage for content files (Phase 14). Defaults to the configured
   * implementation (Cloudflare R2, else in-memory). Tests inject an in-memory
   * instance so no real R2 credentials are needed.
   */
  objectStorage?: ObjectStorage;
  /**
   * Push provider for FCM (Phase 15). Defaults to the configured implementation
   * (Firebase when credentials are present, else a logging no-op). Tests inject
   * a fake so no real Firebase credentials are needed.
   */
  pushProvider?: PushNotificationProvider;
  /**
   * Outbound email provider. Defaults to the configured implementation (Gmail
   * SMTP when EMAIL_USER/EMAIL_PASS are present, else a logging no-op). Tests
   * inject a fake so no real mailbox is needed.
   */
  emailProvider?: EmailProvider;
}

/**
 * Composition root for the identity/authorization stack. Wires repositories →
 * services → middleware once, so routers receive fully-constructed collaborators
 * and stay declarative.
 */
export interface Container {
  db: Knex;
  config: AppConfig;
  logger: Logger;
  eventBus: EventBus;

  auditService: AuditService;
  userService: UserService;
  userDeletionService: UserDeletionService;
  roleRepository: RoleRepository;
  rbacService: RbacService;
  authorizationService: AuthorizationService;
  passwordService: PasswordService;
  tokenService: TokenService;
  refreshSessionService: RefreshSessionService;
  authService: AuthService;
  veterinarianService: VeterinarianService;
  supervisorService: SupervisorService;

  organizationRepository: OrganizationRepository;
  membershipRepository: MembershipRepository;
  organizationRbacRepository: OrganizationRbacRepository;
  organizationFollowRepository: OrganizationFollowRepository;
  organizationReviewRepository: OrganizationReviewRepository;
  organizationService: OrganizationService;
  organizationPurgeService: OrganizationPurgeService;
  membershipService: MembershipService;
  organizationSupervisorService: OrganizationSupervisorService;
  organizationEngagementService: OrganizationEngagementService;
  organizationBroadcastService: OrganizationBroadcastService;

  animalRepository: AnimalRepository;
  animalOwnershipRepository: AnimalOwnershipRepository;
  animalPublicationRepository: AnimalPublicationRepository;
  publicationInteractionRepository: PublicationInteractionRepository;
  animalTransferRequestRepository: AnimalTransferRequestRepository;
  animalService: AnimalService;
  animalOwnershipService: AnimalOwnershipService;
  animalPublicationService: AnimalPublicationService;
  publicationInteractionService: PublicationInteractionService;
  animalTransferRequestService: AnimalTransferRequestService;

  clinicAppointmentRepository: ClinicAppointmentRepository;
  clinicAppointmentService: ClinicAppointmentService;
  clinicClientRepository: ClinicClientRepository;
  clinicClientService: ClinicClientService;
  clinicRecordRepository: ClinicRecordRepository;
  clinicRecordService: ClinicRecordService;
  clientAccountRepository: ClientAccountRepository;
  clientAccountService: ClientAccountService;
  clientAccountDueNotifier: ClientAccountDueNotifier;
  salesRepository: SalesRepository;
  inventoryService: InventoryService;
  salesService: SalesService;
  financeService: FinanceService;
  financeReportService: FinanceReportService;
  orgToolsService: OrgToolsService;
  organizationPostService: OrganizationPostService;

  clinicPetRepository: ClinicPetRepository;
  medicalRecordRepository: MedicalRecordRepository;
  vaccinationRepository: VaccinationRepository;
  clinicPetService: ClinicPetService;
  medicalRecordService: MedicalRecordService;
  vaccinationService: VaccinationService;
  medicalHistoryService: MedicalHistoryService;
  clinicDashboardService: ClinicDashboardService;
  organizationOperabilityService: OrganizationOperabilityService;
  animalReminderService: AnimalReminderService;
  quickReviewTemplateService: QuickReviewTemplateService;

  farmDetailsRepository: FarmDetailsRepository;
  poultryFlockRepository: PoultryFlockRepository;
  farmProfileRepository: FarmProfileRepository;
  farmSubscriptionRenewalRepository: FarmSubscriptionRenewalRepository;
  poultryDailyRecordRepository: PoultryDailyRecordRepository;
  farmExpenseRepository: FarmExpenseRepository;
  poultryHealthEventRepository: PoultryHealthEventRepository;
  farmAppointmentRepository: FarmAppointmentRepository;
  poultryCaseRepository: PoultryCaseRepository;
  farmJoinService: FarmJoinService;
  poultrySupervisionService: PoultrySupervisionService;
  poultryFlockService: PoultryFlockService;
  farmProfileService: FarmProfileService;
  farmSubscriptionService: FarmSubscriptionService;
  poultryDailyRecordService: PoultryDailyRecordService;
  farmExpenseService: FarmExpenseService;
  poultryHealthEventService: PoultryHealthEventService;
  farmAppointmentService: FarmAppointmentService;
  poultryCaseService: PoultryCaseService;

  sheepBatchRepository: SheepBatchRepository;
  sheepDailyRecordRepository: SheepDailyRecordRepository;
  sheepHealthEventRepository: SheepHealthEventRepository;
  sheepCaseRepository: SheepCaseRepository;
  sheepBatchService: SheepBatchService;
  sheepDailyRecordService: SheepDailyRecordService;
  sheepHealthEventService: SheepHealthEventService;
  sheepCaseService: SheepCaseService;

  cattleBatchRepository: CattleBatchRepository;
  cattleDailyRecordRepository: CattleDailyRecordRepository;
  cattleHealthEventRepository: CattleHealthEventRepository;
  cattleCaseRepository: CattleCaseRepository;
  cattleBatchService: CattleBatchService;
  cattleDailyRecordService: CattleDailyRecordService;
  cattleHealthEventService: CattleHealthEventService;
  cattleCaseService: CattleCaseService;

  veterinaryStoreProductRepository: VeterinaryStoreProductRepository;
  veterinaryStoreProductService: VeterinaryStoreProductService;
  veterinaryOfficeProductRepository: VeterinaryOfficeProductRepository;
  veterinaryOfficeProductService: VeterinaryOfficeProductService;
  veterinaryOfficeDashboardService: VeterinaryOfficeDashboardService;

  petStoreCategoryRepository: PetStoreCategoryRepository;
  petStoreProductRepository: PetStoreProductRepository;
  petStoreCartRepository: PetStoreCartRepository;
  petStoreOrderRepository: PetStoreOrderRepository;
  petStoreCatalogService: PetStoreCatalogService;
  petStoreCartService: PetStoreCartService;
  petStoreOrderService: PetStoreOrderService;
  petStoreAdminService: PetStoreAdminService;
  vetStoreCategoryRepository: VeterinarianStoreCategoryRepository;
  vetStoreProductRepository: VeterinarianStoreProductRepository;
  vetStoreCartRepository: VeterinarianStoreCartRepository;
  vetStoreOrderRepository: VeterinarianStoreOrderRepository;
  vetStoreCatalogService: VeterinarianStoreCatalogService;
  vetStoreCartService: VeterinarianStoreCartService;
  vetStoreOrderService: VeterinarianStoreOrderService;
  organizationStoreCartRepository: OrganizationStoreCartRepository;
  organizationStoreOrderRepository: OrganizationStoreOrderRepository;
  organizationStoreCartService: OrganizationStoreCartService;
  organizationStoreOrderService: OrganizationStoreOrderService;
  vetStoreAdminService: VeterinarianStoreAdminService;

  traderRepository: TraderRepository;
  traderService: TraderService;
  poultryOfferRepository: PoultryOfferRepository;
  poultryOfferService: PoultryOfferService;
  eggOfferRepository: EggOfferRepository;
  eggOfferService: EggOfferService;
  hatcheryOfferRepository: HatcheryOfferRepository;
  hatcheryOfferService: HatcheryOfferService;
  exchangeRateRepository: ExchangeRateRepository;
  exchangeRateService: ExchangeRateService;
  poultryMarketStatisticsRepository: PoultryMarketStatisticsRepository;
  poultryMarketStatisticsService: PoultryMarketStatisticsService;
  marketAccessRepository: MarketAccessRepository;
  marketAccessService: MarketAccessService;

  conversationRepository: ConversationRepository;
  messageRepository: MessageRepository;
  chatService: ChatService;

  aiSettingsRepository: AiSettingsRepository;
  aiSettingsService: AiSettingsService;
  consultationRepository: ThreadRepository;
  inquiryRepository: ThreadRepository;
  supportRepository: ThreadRepository;
  consultationService: SupportThreadService;
  inquiryService: SupportThreadService;
  supportService: SupportThreadService;
  subscriptionInfoService: SubscriptionInfoService;

  vetServiceMedia: VetServiceMedia;
  vetServiceListingRepository: VetServiceListingRepository;
  vetServiceRequestRepository: VetServiceRequestRepository;
  vetServiceOfferRepository: VetServiceOfferRepository;
  vetServiceListingRequestRepository: VetServiceListingRequestRepository;
  vetServiceListingService: VetServiceListingService;
  vetServiceRequestService: VetServiceRequestService;
  vetServiceOfferService: VetServiceOfferService;
  vetServiceListingRequestService: VetServiceListingRequestService;
  vetJobMedia: VetJobMedia;
  vetJobOfferRepository: VetJobOfferRepository;
  vetJobSeekerProfileRepository: VetJobSeekerProfileRepository;
  vetJobApplicationRepository: VetJobApplicationRepository;
  vetJobOfferService: VetJobOfferService;
  vetJobSeekerProfileService: VetJobSeekerProfileService;
  vetJobApplicationService: VetJobApplicationService;
  vetCourseMedia: VetCourseMedia;
  vetCourseRepository: VetCourseRepository;
  vetCourseRegistrationRepository: VetCourseRegistrationRepository;
  vetCourseService: VetCourseService;
  vetCourseRegistrationService: VetCourseRegistrationService;
  syndicateMedia: SyndicateMedia;
  syndicateDetailsRepository: SyndicateDetailsRepository;
  syndicateAnnouncementRepository: SyndicateAnnouncementRepository;
  syndicateSubmissionRepository: SyndicateSubmissionRepository;
  syndicateService: SyndicateService;
  syndicateAnnouncementService: SyndicateAnnouncementService;
  syndicateSubmissionService: SyndicateSubmissionService;
  syndicateRegistrationRepository: SyndicateRegistrationRepository;
  syndicateMemberService: SyndicateMemberService;
  syndicateServiceItems: SyndicateServiceItems;
  userNameDirectory: UserNameDirectory;
  chatRoomRepository: ChatRoomRepository;
  chatRoomService: ChatRoomService;
  reportRepository: ReportRepository;
  reportService: ReportService;

  objectStorage: ObjectStorage;
  contentRepository: ContentRepository;
  contentFileRepository: ContentFileRepository;
  categoryRepository: CategoryRepository;
  contentService: ContentService;
  categoryService: CategoryService;
  tipRepository: TipRepository;
  tipEngagementRepository: TipEngagementRepository;
  tipService: TipService;
  newsRepository: NewsRepository;
  newsBookmarkRepository: NewsBookmarkRepository;
  newsService: NewsService;
  searchService: SearchService;
  adCampaignRepository: AdCampaignRepository;
  adSlideRepository: AdSlideRepository;
  advertisementService: AdvertisementService;
  homeSectionImageRepository: HomeSectionImageRepository;
  homeSectionImageService: HomeSectionImageService;
  sectionVisibilityService: SectionVisibilityService;
  featuredOrganizationRepository: FeaturedOrganizationRepository;
  featuredOrganizationService: FeaturedOrganizationService;

  supervisorRepository: SupervisorRepository;
  pushProvider: PushNotificationProvider;
  pushNotificationService: PushNotificationService;
  emailProvider: EmailProvider;
  emailService: EmailService;
  deviceTokenRepository: DeviceTokenRepository;
  notificationRepository: NotificationRepository;
  preferenceRepository: PreferenceRepository;
  notificationPolicy: NotificationPolicy;
  notificationService: NotificationService;
  notificationVideoLinkService: NotificationVideoLinkService;
  notificationEventHandler: NotificationEventHandler;
  veterinarianApprovalEmailHandler: VeterinarianApprovalEmailHandler;
  subscriptionExpiryNotifier: SubscriptionExpiryNotifier;
  vaccinationDueNotifier: VaccinationDueNotifier;
  farmAppointmentDueNotifier: FarmAppointmentDueNotifier;

  adminDashboardService: AdminDashboardService;

  /** `authenticate` middleware (verifies the access token, loads `req.auth`). */
  authenticate: RequestHandler;
  /**
   * Same as `authenticate`, but tolerates a `PENDING_VERIFICATION` account's
   * token — the small explicit self-service allowlist an ONBOARDING user
   * (unverified Pet Owner, or not-yet-approved Veterinarian) needs (see `authenticate.middleware.ts`'s
   * `CreateAuthenticateOptions` doc comment for the exact route list). Use
   * `authenticate` everywhere else.
   */
  authenticatePendingOk: RequestHandler;
  /** `authorize(permission)` / `requireApprovedVeterinarian()` guards. */
  authorization: AuthorizationMiddleware;
}

export function createContainer(deps: ContainerDeps): Container {
  const { db, config, logger } = deps;
  const eventBus = deps.eventBus ?? new InMemoryEventBus(logger);

  // --- audit ------------------------------------------------------------
  const auditService = new AuditService(new AuditRepository(db), logger);

  // --- rbac -----------------------------------------------------------
  const roleRepository = new RoleRepository(db);
  const permissionRepository = new PermissionRepository(db);
  const rbacService = new RbacService(
    db,
    roleRepository,
    permissionRepository,
    auditService,
    logger,
  );

  // --- organization RBAC repos (needed by AuthorizationService) -----
  const organizationRepository = new OrganizationRepository(db);
  const membershipRepository = new MembershipRepository(db);
  const organizationRbacRepository = new OrganizationRbacRepository(db);
  const supervisorRepository = new SupervisorRepository(db);

  const authorizationService = new AuthorizationService(
    roleRepository,
    permissionRepository,
    logger,
    { memberships: membershipRepository, orgRbac: organizationRbacRepository },
    supervisorRepository,
  );

  // --- auth primitives ----------------------------------------------
  const passwordService = new PasswordService(config.auth);
  const tokenService = new TokenService(config.auth, logger);
  const refreshSessionRepository = new RefreshSessionRepository(db);
  const refreshSessionService = new RefreshSessionService(
    db,
    refreshSessionRepository,
    tokenService,
    auditService,
    logger,
  );

  // --- object storage (hoisted: needed by UserService & VeterinarianService
  // for avatar / document presigned uploads, as well as the content module) --
  const objectStorage = deps.objectStorage ?? createObjectStorage(config, logger);

  // --- outbound email (hoisted: needed by EmailVerificationService, which
  // AuthService depends on for mandatory registration verification — Gmail
  // SMTP when EMAIL_USER/EMAIL_PASS are set, else a logging no-op) --------
  const emailProvider: EmailProvider = deps.emailProvider ?? createEmailProvider(config, logger);
  const emailService = new EmailService(emailProvider, logger);
  const emailVerificationRepository = new EmailVerificationRepository(db);
  const emailVerificationService = new EmailVerificationService(
    db,
    emailVerificationRepository,
    emailService,
    auditService,
    config.auth.emailVerification,
    logger,
  );
  // Same one-time-code machinery (TTL / attempts / cooldown), scoped to the
  // PASSWORD_RESET purpose so reset and verification codes never interact.
  const passwordResetCodeService = new EmailVerificationService(
    db,
    new EmailVerificationRepository(db, 'PASSWORD_RESET'),
    emailService,
    auditService,
    config.auth.emailVerification,
    logger,
    {
      subject: 'Reset your Bytari password',
      intro: 'Your Bytari password reset code is:',
    },
  );

  // --- users -------------------------------------------------------
  const userRepository = new UserRepository(db);
  const userService = new UserService(
    db,
    userRepository,
    refreshSessionRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  const userDeletionService = new UserDeletionService(
    db,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const organizationPurgeService = new OrganizationPurgeService(
    db,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- auth orchestration -----------------------------------------
  const authService = new AuthService(
    db,
    userService,
    passwordService,
    tokenService,
    refreshSessionService,
    roleRepository,
    auditService,
    emailVerificationService,
    logger,
    passwordResetCodeService,
  );

  // --- veterinarian workflow -----------------------------------
  const veterinarianRepository = new VeterinarianRepository(db);
  const veterinarianService = new VeterinarianService(
    db,
    veterinarianRepository,
    new VeterinarianDocumentRepository(db),
    userService,
    roleRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- system supervisors ------------------------------------
  const supervisorService = new SupervisorService(
    db,
    supervisorRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );

  // --- organizations (Phase 3) --------------------------------
  const organizationService = new OrganizationService(
    db,
    organizationRepository,
    membershipRepository,
    organizationRbacRepository,
    userService,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );
  const membershipService = new MembershipService(
    db,
    membershipRepository,
    organizationRbacRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );
  const poultrySupervisionService = new PoultrySupervisionService(
    db,
    new PoultrySupervisionRepository(db),
    membershipRepository,
    organizationRbacRepository,
    userService,
    auditService,
    eventBus,
    objectStorage,
  );
  const organizationSupervisorService = new OrganizationSupervisorService(
    db,
    membershipRepository,
    organizationRbacRepository,
    organizationRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );
  const organizationFollowRepository = new OrganizationFollowRepository(db);
  const organizationReviewRepository = new OrganizationReviewRepository(db);
  const organizationEngagementService = new OrganizationEngagementService(
    organizationRepository,
    organizationFollowRepository,
    organizationReviewRepository,
    logger,
    new OrganizationLikeRepository(db),
    membershipRepository,
    auditService,
    db,
  );
  const organizationBroadcastService = new OrganizationBroadcastService(
    organizationRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinary Syndicates / Unions ----------------------------------
  const syndicateMedia = new SyndicateMedia(objectStorage, logger);
  const syndicateDetailsRepository = new SyndicateDetailsRepository(db);
  const syndicateAnnouncementRepository = new SyndicateAnnouncementRepository(db);
  const syndicateSubmissionRepository = new SyndicateSubmissionRepository(db);
  const syndicateRegistrationRepository = new SyndicateRegistrationRepository(db);
  // Constructed here (not with the rest of notifications below) so the
  // syndicate module can clear an officer's "new submission" alerts.
  const notificationRepository = new NotificationRepository(db);
  const notificationReads: NotificationReadPort = {
    markReadForEntity: async (userId, entityType, entityId) => {
      const ids = await db.transaction((tx) =>
        notificationRepository.markReadByEntity(userId, entityType, entityId, tx),
      );
      for (const notificationId of ids) {
        eventBus.publish('notification.read', { notificationId, recipientUserId: userId });
      }
    },
    countUnreadForEntities: (userId, entityType, entityIds) =>
      notificationRepository.countUnreadByEntities(userId, entityType, entityIds),
  };
  const syndicateService = new SyndicateService(
    db,
    syndicateDetailsRepository,
    organizationRepository,
    membershipRepository,
    organizationRbacRepository,
    organizationFollowRepository,
    authorizationService,
    syndicateMedia,
    auditService,
    eventBus,
    logger,
    syndicateRegistrationRepository,
    syndicateSubmissionRepository,
  );
  const syndicateAnnouncementService = new SyndicateAnnouncementService(
    db,
    syndicateAnnouncementRepository,
    syndicateService,
    syndicateMedia,
    auditService,
    eventBus,
    logger,
  );
  const syndicateSubmissionService = new SyndicateSubmissionService(
    db,
    syndicateSubmissionRepository,
    syndicateService,
    syndicateMedia,
    userService,
    auditService,
    eventBus,
    logger,
    notificationReads,
  );

  // --- animals & ownership (Phase 4) --------------------------
  const animalRepository = new AnimalRepository(db);
  const animalOwnershipRepository = new AnimalOwnershipRepository(db);
  const animalService = new AnimalService(
    db,
    animalRepository,
    animalOwnershipRepository,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );
  const animalOwnershipService = new AnimalOwnershipService(
    db,
    animalRepository,
    animalOwnershipRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );

  // --- animal lifecycle publications (Phase 7) ---------------
  const animalPublicationRepository = new AnimalPublicationRepository(db);
  const animalPublicationService = new AnimalPublicationService(
    db,
    animalPublicationRepository,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );
  const publicationInteractionRepository = new PublicationInteractionRepository(db);

  // --- animal ownership transfer requests (request/acceptance) -----
  const animalTransferRequestRepository = new AnimalTransferRequestRepository(db);
  const animalTransferRequestService = new AnimalTransferRequestService(
    db,
    animalTransferRequestRepository,
    animalOwnershipService,
    userService,
    auditService,
    eventBus,
    logger,
  );

  // --- clinic appointments (Pet Owner ↔ Clinic booking) ----------
  const clinicAppointmentRepository = new ClinicAppointmentRepository(db);
  // Clinic ↔ pet relationship = the clinic's own records (no link table).
  const clinicPetRepository = new ClinicPetRepository(db);
  const farmSubscriptionRenewalRepository = new FarmSubscriptionRenewalRepository(db);
  // The shared "may this organization operate?" rule (status + subscription).
  const organizationOperabilityService = new OrganizationOperabilityService(
    farmSubscriptionRenewalRepository,
    authorizationService,
  );

  const clinicAppointmentService = new ClinicAppointmentService(
    db,
    clinicAppointmentRepository,
    animalService,
    organizationRepository,
    membershipRepository,
    auditService,
    eventBus,
    logger,
    organizationOperabilityService,
  );

  // --- Clinic Dashboard V36: breeders + fields ----------------------
  const clinicClientRepository = new ClinicClientRepository(db);
  const clinicClientService = new ClinicClientService(
    db,
    clinicClientRepository,
    organizationRepository,
    membershipRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  // … Part 2: their medical records.
  const clinicRecordRepository = new ClinicRecordRepository(db);
  const clinicRecordService = new ClinicRecordService(
    db,
    clinicRecordRepository,
    clinicClientService,
    authorizationService,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  // … client accounts, debt ledger & collections (clinics + offices).
  const clientAccountRepository = new ClientAccountRepository(db);
  const clientAccountService = new ClientAccountService(
    db,
    clientAccountRepository,
    clinicClientService,
    auditService,
    eventBus,
    logger,
  );
  const clientAccountDueNotifier = new ClientAccountDueNotifier(clientAccountService, logger);
  // … inventory, sales receipts & returns (clinics + offices), on the same ledger.
  const salesRepository = new SalesRepository(db);
  const inventoryService = new InventoryService(
    db,
    salesRepository,
    authorizationService,
    objectStorage,
    auditService,
    (userId) => clinicClientService.userDisplayName(userId),
    logger,
  );
  // Slice C org tools: dose history, receipt template, activity log, office dates / notes.
  const orgToolsService = new OrgToolsService(
    db,
    new OrgToolsRepository(db),
    inventoryService,
    objectStorage,
    auditService,
    (userId) => clinicClientService.userDisplayName(userId),
    logger,
  );
  // Clinic posts (V36 "إدارة المنشورات" + the public clinic profile feed).
  const organizationPostService = new OrganizationPostService(
    db,
    new OrganizationPostRepository(db),
    organizationRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const salesService = new SalesService(
    db,
    salesRepository,
    inventoryService,
    clientAccountService,
    clinicClientService,
    organizationRepository,
    auditService,
    (organizationId) => orgToolsService.getReceiptSettings(organizationId),
    logger,
  );
  // … purchases, suppliers, expenses, reports and alerts (finance slice B).
  const financeService = new FinanceService(
    db,
    new FinanceRepository(db),
    salesRepository,
    auditService,
    (userId) => clinicClientService.userDisplayName(userId),
    logger,
  );
  const financeReportService = new FinanceReportService(
    new FinanceReportRepository(db),
    inventoryService,
    (organizationId) => orgToolsService.upcomingDates(organizationId),
  );

  // --- veterinary care (Phase 5) -----------------------------
  const medicalRecordRepository = new MedicalRecordRepository(db);
  const vaccinationRepository = new VaccinationRepository(db);
  const clinicPetService = new ClinicPetService(
    clinicPetRepository,
    animalRepository,
    auditService,
    objectStorage,
    db,
    eventBus,
  );
  // Medical-record attachments (prescription photo / files) — clinic-scoped R2 keys.
  const medicalAttachments = new MedicalAttachments(objectStorage, logger);
  const medicalRecordService = new MedicalRecordService(
    db,
    medicalRecordRepository,
    animalRepository,
    auditService,
    eventBus,
    medicalAttachments,
    logger,
  );
  const clinicNameLookup = new ClinicNameLookup(db);
  const vaccinationService = new VaccinationService(
    db,
    vaccinationRepository,
    animalRepository,
    animalOwnershipRepository,
    auditService,
    eventBus,
    logger,
    clinicNameLookup,
  );
  // Phase 8 — composed read-only medical history (records + vaccinations).
  const medicalHistoryService = new MedicalHistoryService(
    medicalRecordRepository,
    vaccinationRepository,
    medicalAttachments,
    logger,
    clinicNameLookup,
  );
  // Clinic Dashboard — stats summary + clinic-visible animal profile (read-only).
  const clinicDashboardService = new ClinicDashboardService(
    new ClinicDashboardRepository(db),
    clinicPetRepository,
    animalService,
    organizationEngagementService,
    authorizationService,
    objectStorage,
  );
  // Legacy-parity clinic care: reminders + quick-review templates.
  const animalReminderService = new AnimalReminderService(
    db,
    new AnimalReminderRepository(db),
    animalOwnershipRepository,
    auditService,
    eventBus,
    logger,
    clinicNameLookup,
  );
  const quickReviewTemplateService = new QuickReviewTemplateService(
    db,
    new QuickReviewTemplateRepository(db),
    auditService,
  );

  // --- farms & poultry (Phase 6) ----------------------------
  const farmDetailsRepository = new FarmDetailsRepository(db);
  const poultryFlockRepository = new PoultryFlockRepository(db);
  const farmJoinService = new FarmJoinService(
    db,
    farmDetailsRepository,
    organizationRepository,
    membershipRepository,
    organizationRbacRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );
  const poultryFlockService = new PoultryFlockService(
    db,
    poultryFlockRepository,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );

  const farmProfileRepository = new FarmProfileRepository(db);
  const poultryDailyRecordRepository = new PoultryDailyRecordRepository(db);
  const farmExpenseRepository = new FarmExpenseRepository(db);
  const poultryHealthEventRepository = new PoultryHealthEventRepository(db);
  const farmAppointmentRepository = new FarmAppointmentRepository(db);
  const poultryCaseRepository = new PoultryCaseRepository(db);
  const farmProfileService = new FarmProfileService(
    db,
    farmProfileRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const farmSubscriptionService = new FarmSubscriptionService(
    db,
    farmSubscriptionRenewalRepository,
    auditService,
    eventBus,
    logger,
  );
  const poultryDailyRecordService = new PoultryDailyRecordService(
    db,
    poultryDailyRecordRepository,
    poultryFlockRepository,
    farmExpenseRepository,
    auditService,
    eventBus,
    logger,
  );
  const farmExpenseService = new FarmExpenseService(
    db,
    farmExpenseRepository,
    auditService,
    eventBus,
    logger,
  );
  const poultryHealthEventService = new PoultryHealthEventService(
    db,
    poultryHealthEventRepository,
    poultryFlockRepository,
    auditService,
    eventBus,
    logger,
  );
  const farmAppointmentService = new FarmAppointmentService(
    db,
    farmAppointmentRepository,
    auditService,
    eventBus,
    membershipRepository,
    logger,
  );
  const poultryCaseService = new PoultryCaseService(
    db,
    poultryCaseRepository,
    poultryFlockRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Sheep Farms & Cattle Farms -----------------------------
  const sheepBatchRepository = new SheepBatchRepository(db);
  const sheepDailyRecordRepository = new SheepDailyRecordRepository(db);
  const sheepHealthEventRepository = new SheepHealthEventRepository(db);
  const sheepCaseRepository = new SheepCaseRepository(db);
  const sheepBatchService = new SheepBatchService(
    db,
    sheepBatchRepository,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );
  const sheepDailyRecordService = new SheepDailyRecordService(
    db,
    sheepDailyRecordRepository,
    sheepBatchRepository,
    farmExpenseRepository,
    auditService,
    eventBus,
    logger,
  );
  const sheepHealthEventService = new SheepHealthEventService(
    db,
    sheepHealthEventRepository,
    sheepBatchRepository,
    auditService,
    eventBus,
    logger,
  );
  const sheepCaseService = new SheepCaseService(
    db,
    sheepCaseRepository,
    sheepBatchRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  const cattleBatchRepository = new CattleBatchRepository(db);
  const cattleDailyRecordRepository = new CattleDailyRecordRepository(db);
  const cattleHealthEventRepository = new CattleHealthEventRepository(db);
  const cattleCaseRepository = new CattleCaseRepository(db);
  const cattleBatchService = new CattleBatchService(
    db,
    cattleBatchRepository,
    auditService,
    eventBus,
    objectStorage,
    logger,
  );
  const cattleDailyRecordService = new CattleDailyRecordService(
    db,
    cattleDailyRecordRepository,
    cattleBatchRepository,
    farmExpenseRepository,
    auditService,
    eventBus,
    logger,
  );
  const cattleHealthEventService = new CattleHealthEventService(
    db,
    cattleHealthEventRepository,
    cattleBatchRepository,
    auditService,
    eventBus,
    logger,
  );
  const cattleCaseService = new CattleCaseService(
    db,
    cattleCaseRepository,
    cattleBatchRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinary Store products (Phase 10) — VETERINARY_STORE only, fully
  // separate from Veterinary Office products below (own table, own service) ---
  const veterinaryStoreProductRepository = new VeterinaryStoreProductRepository(db);
  const veterinaryStoreProductService = new VeterinaryStoreProductService(
    db,
    veterinaryStoreProductRepository,
    organizationRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinary Office products — VETERINARY_OFFICE only, fully separate
  // from Veterinary Store products above (own table, own service) ---
  const veterinaryOfficeProductRepository = new VeterinaryOfficeProductRepository(db);
  const veterinaryOfficeProductService = new VeterinaryOfficeProductService(
    db,
    veterinaryOfficeProductRepository,
    organizationRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  // --- Organization stores (Clinic Store + Veterinary Office Store): cart,
  // checkout, orders over the `veterinary_office_products` catalogue ---
  const organizationStoreCartRepository = new OrganizationStoreCartRepository(db);
  const organizationStoreOrderRepository = new OrganizationStoreOrderRepository(db);
  const organizationStoreCartService = new OrganizationStoreCartService(
    db,
    organizationStoreCartRepository,
    veterinaryOfficeProductRepository,
    veterinaryOfficeProductService,
    organizationRepository,
    objectStorage,
  );
  const organizationStoreOrderService = new OrganizationStoreOrderService(
    db,
    organizationStoreOrderRepository,
    organizationStoreCartRepository,
    veterinaryOfficeProductService,
    organizationRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const veterinaryOfficeDashboardService = new VeterinaryOfficeDashboardService(
    veterinaryOfficeProductRepository,
    organizationEngagementService,
    organizationStoreOrderRepository,
  );

  // --- Pet Owners Store (platform-run consumer storefront) ----
  const petStoreCategoryRepository = new PetStoreCategoryRepository(db);
  const petStoreProductRepository = new PetStoreProductRepository(db);
  const petStoreCartRepository = new PetStoreCartRepository(db);
  const petStoreOrderRepository = new PetStoreOrderRepository(db);
  const petStoreCatalogService = new PetStoreCatalogService(
    petStoreCategoryRepository,
    petStoreProductRepository,
    objectStorage,
    logger,
  );
  const petStoreCartService = new PetStoreCartService(
    db,
    petStoreCartRepository,
    petStoreProductRepository,
    objectStorage,
    logger,
  );
  const petStoreOrderService = new PetStoreOrderService(
    db,
    petStoreOrderRepository,
    petStoreCartRepository,
    petStoreProductRepository,
    auditService,
    eventBus,
    logger,
  );
  const petStoreAdminService = new PetStoreAdminService(
    db,
    petStoreProductRepository,
    petStoreCategoryRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinarian Store (platform-run consumer storefront for
  // Veterinarian-mode users; own tables, mirrors Pet Owners Store) ----
  const vetStoreCategoryRepository = new VeterinarianStoreCategoryRepository(db);
  const vetStoreProductRepository = new VeterinarianStoreProductRepository(db);
  const vetStoreCartRepository = new VeterinarianStoreCartRepository(db);
  const vetStoreOrderRepository = new VeterinarianStoreOrderRepository(db);
  const vetStoreCatalogService = new VeterinarianStoreCatalogService(
    vetStoreCategoryRepository,
    vetStoreProductRepository,
    objectStorage,
    logger,
  );
  const vetStoreCartService = new VeterinarianStoreCartService(
    db,
    vetStoreCartRepository,
    vetStoreProductRepository,
    objectStorage,
    logger,
  );
  const vetStoreOrderService = new VeterinarianStoreOrderService(
    db,
    vetStoreOrderRepository,
    vetStoreCartRepository,
    vetStoreProductRepository,
    auditService,
    eventBus,
    logger,
  );
  const vetStoreAdminService = new VeterinarianStoreAdminService(
    db,
    vetStoreProductRepository,
    vetStoreCategoryRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- Poultry Markets (trader registration / offers / exchange rates) ---
  const traderRepository = new TraderRepository(db);
  const traderService = new TraderService(
    db,
    traderRepository,
    userService,
    auditService,
    eventBus,
    logger,
  );
  const poultryOfferRepository = new PoultryOfferRepository(db);
  const poultryOfferService = new PoultryOfferService(
    db,
    poultryOfferRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const eggOfferRepository = new EggOfferRepository(db);
  const eggOfferService = new EggOfferService(
    db,
    eggOfferRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const hatcheryOfferRepository = new HatcheryOfferRepository(db);
  const hatcheryOfferService = new HatcheryOfferService(
    db,
    hatcheryOfferRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const exchangeRateRepository = new ExchangeRateRepository(db);
  const exchangeRateService = new ExchangeRateService(
    db,
    exchangeRateRepository,
    auditService,
    eventBus,
    logger,
  );
  const poultryMarketStatisticsRepository = new PoultryMarketStatisticsRepository(db);
  const poultryMarketStatisticsService = new PoultryMarketStatisticsService(
    poultryMarketStatisticsRepository,
    logger,
  );
  const marketAccessRepository = new MarketAccessRepository(db);
  const marketAccessService = new MarketAccessService(
    traderRepository,
    marketAccessRepository,
    authorizationService,
  );

  // --- chat & real-time messaging (Phase 12) -----------------
  const conversationRepository = new ConversationRepository(db);
  const messageRepository = new MessageRepository(db);
  const chatService = new ChatService(
    db,
    conversationRepository,
    messageRepository,
    membershipRepository,
    organizationRepository,
    userService,
    auditService,
    eventBus,
    logger,
    new ChatAttachmentMedia(objectStorage),
    notificationReads,
    organizationOperabilityService,
  );
  // Listing contact opens an ANIMAL_PUBLICATION conversation — needs the chat service.
  const publicationInteractionService = new PublicationInteractionService(
    publicationInteractionRepository,
    animalPublicationService,
    chatService,
    eventBus,
    logger,
  );
  const syndicateMemberService = new SyndicateMemberService(
    db,
    syndicateRegistrationRepository,
    organizationRepository,
    userService,
    chatService,
    organizationBroadcastService,
    organizationSupervisorService,
    auditService,
    eventBus,
    logger,
  );
  const syndicateServiceItems = new SyndicateServiceItems(
    db,
    new SyndicateServiceItemRepository(db),
    organizationRepository,
    auditService,
    logger,
  );

  // --- Global Chat rooms — public discussion rooms (an `organizations` row
  // of type CHAT_ROOM, reusing membership/supervisor RBAC + the chat module's
  // conversations/messages tables as-is) ------------------------------
  const chatRoomRepository = new ChatRoomRepository(db);
  const chatRoomService = new ChatRoomService(
    db,
    chatRoomRepository,
    organizationRepository,
    membershipRepository,
    organizationRbacRepository,
    conversationRepository,
    messageRepository,
    userService,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );

  // --- content reporting ("الإبلاغ عن الرسالة") — self-contained, reused by
  // Global Chat's per-message / per-room report entry ------------------
  const reportRepository = new ReportRepository(db);
  const reportService = new ReportService(
    reportRepository,
    messageRepository,
    organizationRepository,
    auditService,
    logger,
    db,
  );

  // --- consultations & inquiries (Phase 13) ------------------
  const aiSettingsRepository = new AiSettingsRepository(db);
  const aiSettingsService = new AiSettingsService(
    db,
    aiSettingsRepository,
    auditService,
    eventBus,
    logger,
  );
  if (!deps.aiResponder && config.ai.enabled && !config.ai.apiKey) {
    logger.error(
      'AI_TOOLKIT_API_KEY is not set — consultation / inquiry AI replies will fail until it is configured',
    );
  }
  const aiResponder: AiResponderPort =
    deps.aiResponder ??
    (config.ai.enabled
      ? new RorkAiResponder(
          {
            url: config.ai.toolkitUrl,
            timeoutMs: config.ai.toolkitTimeoutMs,
            apiKey: config.ai.apiKey,
            model: config.ai.model,
          },
          logger,
        )
      : new NoopAiResponder());
  const consultationRepository = new ThreadRepository(db, {
    threadTable: 'consultations',
    messageTable: 'consultation_messages',
    hasAnimal: true,
    hasAnimalType: true,
    hasCategory: false,
  });
  const inquiryRepository = new ThreadRepository(db, {
    threadTable: 'inquiries',
    messageTable: 'inquiry_messages',
    hasAnimal: false,
    hasAnimalType: false,
    hasCategory: true,
  });
  const supportRepository = new ThreadRepository(db, {
    threadTable: 'support_threads',
    messageTable: 'support_thread_messages',
    hasAnimal: false,
    hasAnimalType: false,
    hasCategory: false,
  });
  const consultationAttachmentMedia = new ThreadAttachmentMedia(
    objectStorage,
    StoragePrefix.consultationAttachments,
  );
  const inquiryAttachmentMedia = new ThreadAttachmentMedia(
    objectStorage,
    StoragePrefix.inquiryAttachments,
  );
  const supportAttachmentMedia = new ThreadAttachmentMedia(
    objectStorage,
    StoragePrefix.supportAttachments,
  );
  const consultationService = new SupportThreadService(
    db,
    CONSULTATION_CONFIG,
    consultationRepository,
    consultationAttachmentMedia,
    aiSettingsService,
    aiResponder,
    authorizationService,
    auditService,
    eventBus,
    animalOwnershipRepository,
    logger,
    notificationReads,
  );
  const inquiryService = new SupportThreadService(
    db,
    INQUIRY_CONFIG,
    inquiryRepository,
    inquiryAttachmentMedia,
    aiSettingsService,
    aiResponder,
    authorizationService,
    auditService,
    eventBus,
    animalOwnershipRepository,
    logger,
    notificationReads,
  );
  const supportService = new SupportThreadService(
    db,
    SUPPORT_CONFIG,
    supportRepository,
    supportAttachmentMedia,
    aiSettingsService,
    aiResponder,
    authorizationService,
    auditService,
    eventBus,
    animalOwnershipRepository,
    logger,
    notificationReads,
  );
  const subscriptionInfoService = new SubscriptionInfoService(
    config.subscriptions.freeTrialDays,
    organizationRepository,
    traderService,
    supportService,
  );

  // --- Veterinary Services marketplace ----------------------
  const vetServiceMedia = new VetServiceMedia(objectStorage);
  const vetServiceListingRepository = new VetServiceListingRepository(db);
  const vetServiceRequestRepository = new VetServiceRequestRepository(db);
  const vetServiceOfferRepository = new VetServiceOfferRepository(db);
  const vetServiceListingRequestRepository = new VetServiceListingRequestRepository(db);
  const vetServiceListingService = new VetServiceListingService(
    db,
    vetServiceListingRepository,
    vetServiceMedia,
    authorizationService,
    auditService,
    eventBus,
    logger,
  );
  const vetServiceRequestService = new VetServiceRequestService(
    db,
    vetServiceRequestRepository,
    vetServiceMedia,
    authorizationService,
    auditService,
    eventBus,
    logger,
  );
  const vetServiceOfferService = new VetServiceOfferService(
    db,
    vetServiceOfferRepository,
    vetServiceRequestService,
    vetServiceMedia,
    authorizationService,
    chatService,
    auditService,
    eventBus,
    logger,
  );
  const vetServiceListingRequestService = new VetServiceListingRequestService(
    db,
    vetServiceListingRequestRepository,
    vetServiceListingService,
    vetServiceMedia,
    authorizationService,
    chatService,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinarian Jobs / Careers -----------------------------------
  const vetJobMedia = new VetJobMedia(objectStorage, logger);
  const vetJobOfferRepository = new VetJobOfferRepository(db);
  const vetJobSeekerProfileRepository = new VetJobSeekerProfileRepository(db);
  const vetJobApplicationRepository = new VetJobApplicationRepository(db);
  const vetJobOfferService = new VetJobOfferService(
    db,
    vetJobOfferRepository,
    authorizationService,
    auditService,
    eventBus,
    vetJobMedia,
    logger,
  );
  const vetJobSeekerProfileService = new VetJobSeekerProfileService(
    db,
    vetJobSeekerProfileRepository,
    vetJobMedia,
    authorizationService,
    auditService,
    eventBus,
    logger,
  );
  const vetJobApplicationService = new VetJobApplicationService(
    db,
    vetJobApplicationRepository,
    vetJobOfferService,
    vetJobSeekerProfileService,
    vetJobMedia,
    authorizationService,
    chatService,
    auditService,
    eventBus,
    logger,
  );

  // --- Veterinarian Courses & Seminars --------------------------------
  const vetCourseMedia = new VetCourseMedia(objectStorage, logger);
  const vetCourseRepository = new VetCourseRepository(db);
  const vetCourseRegistrationRepository = new VetCourseRegistrationRepository(db);
  const vetCourseService = new VetCourseService(
    db,
    vetCourseRepository,
    vetCourseMedia,
    authorizationService,
    auditService,
    eventBus,
    logger,
  );
  const vetCourseRegistrationService = new VetCourseRegistrationService(
    db,
    vetCourseRegistrationRepository,
    vetCourseRepository,
    vetCourseService,
    vetCourseMedia,
    authorizationService,
    auditService,
    eventBus,
    logger,
  );

  // --- content management (Phase 14) ------------------------
  // `objectStorage` was hoisted above (needed earlier by UserService / VeterinarianService).
  const contentRepository = new ContentRepository(db);
  const contentFileRepository = new ContentFileRepository(db);
  const categoryRepository = new CategoryRepository(db);
  const contentEngagementRepository = new ContentEngagementRepository(db);
  const contentCommentRepository = new ContentCommentRepository(db);
  const contentRatingRepository = new ContentRatingRepository(db);
  const contentService = new ContentService(
    db,
    contentRepository,
    contentFileRepository,
    categoryRepository,
    contentEngagementRepository,
    contentCommentRepository,
    contentRatingRepository,
    objectStorage,
    auditService,
    eventBus,
    logger,
  );
  const categoryService = new CategoryService(
    db,
    categoryRepository,
    auditService,
    eventBus,
    logger,
  );
  const tipRepository = new TipRepository(db);
  const tipEngagementRepository = new TipEngagementRepository(db);
  const tipService = new TipService(
    db,
    tipRepository,
    tipEngagementRepository,
    categoryRepository,
    objectStorage,
    auditService,
    logger,
  );
  const newsRepository = new NewsRepository(db);
  const newsBookmarkRepository = new NewsBookmarkRepository(db);
  const newsService = new NewsService(
    db,
    newsRepository,
    newsBookmarkRepository,
    categoryRepository,
    objectStorage,
    auditService,
    logger,
  );

  // --- advertisements (multi-section campaigns + ordered slides) ---
  const adCampaignRepository = new AdCampaignRepository(db);
  const adSlideRepository = new AdSlideRepository(db);
  const advertisementService = new AdvertisementService(
    db,
    adCampaignRepository,
    adSlideRepository,
    objectStorage,
    auditService,
    logger,
  );

  // --- home-page section images (admin-managed, fall back to built-in icons) ---
  const homeSectionImageRepository = new HomeSectionImageRepository(db);
  const homeSectionImageService = new HomeSectionImageService(
    db,
    homeSectionImageRepository,
    objectStorage,
    auditService,
    logger,
  );
  // Sections-page visibility switches (e.g. the Veterinary Syndicate section).
  const sectionVisibilityService = new SectionVisibilityService(
    db,
    new SectionVisibilityRepository(db),
    auditService,
  );
  // Featured clinics / offices of the home carousel (existing organizations only).
  const featuredOrganizationRepository = new FeaturedOrganizationRepository(db);
  const featuredOrganizationService = new FeaturedOrganizationService(
    db,
    featuredOrganizationRepository,
    organizationRepository,
    organizationService,
    organizationEngagementService,
    auditService,
  );

  // --- notifications & FCM (Phase 15) -----------------------
  // Reuses the Phase-1 push infrastructure (provider abstraction + Firebase
  // adapter + PushNotificationService). Domain modules stay Firebase-unaware:
  // events → NotificationEventHandler → NotificationService → in-app row (+ FCM).
  const pushProvider: PushNotificationProvider =
    deps.pushProvider ?? createPushProvider(config, logger);
  const deviceTokenRepository = new DeviceTokenRepository(db);
  const pushNotificationService = new PushNotificationService(
    pushProvider,
    deviceTokenRepository,
    logger,
  );
  const preferenceRepository = new PreferenceRepository(db);
  const notificationVideoLinkService = new NotificationVideoLinkService(
    db,
    new NotificationVideoLinkRepository(db),
    auditService,
  );
  const notificationService = new NotificationService(
    db,
    notificationRepository,
    deviceTokenRepository,
    preferenceRepository,
    pushNotificationService,
    userService,
    auditService,
    eventBus,
    logger,
    // Tests: no back-off, so a retried push can't land after the test ends.
    config.env === 'test'
      ? {
          pushRetryDelaysMs: [0, 0],
          storage: objectStorage,
          videoLinks: notificationVideoLinkService,
        }
      : { storage: objectStorage, videoLinks: notificationVideoLinkService },
  );
  const notificationRecipientRepository = new NotificationRecipientRepository(db);
  const subscriptionExpiryNotifier = new SubscriptionExpiryNotifier(
    notificationRecipientRepository,
    notificationService,
    logger,
  );
  const notificationPolicy = new NotificationPolicy({
    conversations: conversationRepository,
    consultations: consultationRepository,
    inquiries: inquiryRepository,
    support: supportRepository,
    memberships: membershipRepository,
    orgRbac: organizationRbacRepository,
    organizations: organizationRepository,
    supervisors: supervisorRepository,
    organizationFollows: organizationFollowRepository,
    recipients: notificationRecipientRepository,
    syndicateRegistrations: syndicateRegistrationRepository,
  });
  const vaccinationDueNotifier = new VaccinationDueNotifier(
    notificationRecipientRepository,
    notificationPolicy,
    notificationService,
    logger,
  );
  const farmAppointmentDueNotifier = new FarmAppointmentDueNotifier(
    farmAppointmentRepository,
    notificationPolicy,
    notificationService,
    logger,
  );
  const notificationEventHandler = new NotificationEventHandler(
    eventBus,
    notificationPolicy,
    notificationService,
    logger,
  );
  notificationEventHandler.start();
  // "تمت الموافقة على حسابك" email — post-commit, failures never affect approval.
  const veterinarianApprovalEmailHandler = new VeterinarianApprovalEmailHandler(
    eventBus,
    userService,
    emailService,
    veterinarianRepository,
    logger,
  );
  veterinarianApprovalEmailHandler.start();

  const adminDashboardSeenRepository = new AdminDashboardSeenRepository(db);
  const adminDashboardService = new AdminDashboardService({
    seen: adminDashboardSeenRepository,
    organizations: organizationService,
    farmSubscriptionRenewals: farmSubscriptionRenewalRepository,
    animals: animalService,
    veterinarians: veterinarianService,
    consultations: consultationRepository,
    inquiries: inquiryRepository,
    supportMessages: supportRepository,
    vetServiceListings: vetServiceListingService,
    vetServiceRequests: vetServiceRequestService,
    vetJobOffers: vetJobOfferService,
    vetJobSeekers: vetJobSeekerProfileService,
    vetCourses: vetCourseService,
    content: contentService,
    advertisements: advertisementService,
    petOwnerStore: petStoreAdminService,
    veterinarianStore: vetStoreAdminService,
    users: userService,
    supervisors: supervisorService,
    conversations: conversationRepository,
    audit: auditService,
    animalPublications: animalPublicationRepository,
    traders: traderService,
    poultryOffers: poultryOfferService,
    eggOffers: eggOfferService,
    hatcheryOffers: hatcheryOfferService,
    reports: reportService,
  });

  const authenticateDeps = { tokens: tokenService, users: userService, roles: roleRepository };
  const authenticate = createAuthenticate(authenticateDeps);
  // See `Container.authenticatePendingOk`'s doc comment for exactly which
  // routes may use this instead of `authenticate`.
  const authenticatePendingOk = createAuthenticate(authenticateDeps, {
    allowOnboarding: true,
  });
  const authorization = createAuthorizationMiddleware(authorizationService);

  // Home header global search — composes the public list services above.
  const searchService = new SearchService(
    {
      authz: authorizationService,
      content: contentService,
      news: newsService,
      tips: tipService,
      organizations: organizationService,
      petStore: petStoreCatalogService,
      vetStore: vetStoreCatalogService,
      courses: vetCourseService,
      jobs: vetJobOfferService,
      services: vetServiceListingService,
      officeProducts: veterinaryOfficeProductService,
    },
    logger,
  );

  return {
    db,
    config,
    logger,
    eventBus,
    auditService,
    userService,
    userDeletionService,
    roleRepository,
    rbacService,
    authorizationService,
    passwordService,
    tokenService,
    refreshSessionService,
    authService,
    veterinarianService,
    supervisorService,
    organizationRepository,
    membershipRepository,
    organizationRbacRepository,
    organizationFollowRepository,
    organizationReviewRepository,
    organizationService,
    organizationPurgeService,
    membershipService,
    organizationSupervisorService,
    organizationEngagementService,
    organizationBroadcastService,
    animalRepository,
    animalOwnershipRepository,
    animalPublicationRepository,
    publicationInteractionRepository,
    animalTransferRequestRepository,
    animalService,
    animalOwnershipService,
    animalPublicationService,
    publicationInteractionService,
    animalTransferRequestService,
    clinicAppointmentRepository,
    clinicAppointmentService,
    clinicClientRepository,
    clinicClientService,
    clinicRecordRepository,
    clinicRecordService,
    clientAccountRepository,
    clientAccountService,
    clientAccountDueNotifier,
    salesRepository,
    inventoryService,
    salesService,
    financeService,
    financeReportService,
    orgToolsService,
    organizationPostService,
    clinicPetRepository,
    medicalRecordRepository,
    vaccinationRepository,
    clinicPetService,
    medicalRecordService,
    vaccinationService,
    medicalHistoryService,
    clinicDashboardService,
    organizationOperabilityService,
    animalReminderService,
    quickReviewTemplateService,
    farmDetailsRepository,
    poultryFlockRepository,
    farmProfileRepository,
    farmSubscriptionRenewalRepository,
    poultryDailyRecordRepository,
    farmExpenseRepository,
    poultryHealthEventRepository,
    farmAppointmentRepository,
    poultryCaseRepository,
    farmJoinService,
    poultrySupervisionService,
    poultryFlockService,
    farmProfileService,
    farmSubscriptionService,
    poultryDailyRecordService,
    farmExpenseService,
    poultryHealthEventService,
    farmAppointmentService,
    poultryCaseService,
    sheepBatchRepository,
    sheepDailyRecordRepository,
    sheepHealthEventRepository,
    sheepCaseRepository,
    sheepBatchService,
    sheepDailyRecordService,
    sheepHealthEventService,
    sheepCaseService,
    cattleBatchRepository,
    cattleDailyRecordRepository,
    cattleHealthEventRepository,
    cattleCaseRepository,
    cattleBatchService,
    cattleDailyRecordService,
    cattleHealthEventService,
    cattleCaseService,
    veterinaryStoreProductRepository,
    veterinaryStoreProductService,
    veterinaryOfficeProductRepository,
    veterinaryOfficeProductService,
    veterinaryOfficeDashboardService,
    petStoreCategoryRepository,
    petStoreProductRepository,
    petStoreCartRepository,
    petStoreOrderRepository,
    petStoreCatalogService,
    petStoreCartService,
    petStoreOrderService,
    petStoreAdminService,
    vetStoreCategoryRepository,
    vetStoreProductRepository,
    vetStoreCartRepository,
    vetStoreOrderRepository,
    vetStoreCatalogService,
    vetStoreCartService,
    vetStoreOrderService,
    vetStoreAdminService,
    organizationStoreCartRepository,
    organizationStoreOrderRepository,
    organizationStoreCartService,
    organizationStoreOrderService,
    traderRepository,
    traderService,
    poultryOfferRepository,
    poultryOfferService,
    eggOfferRepository,
    eggOfferService,
    hatcheryOfferRepository,
    hatcheryOfferService,
    exchangeRateRepository,
    exchangeRateService,
    poultryMarketStatisticsRepository,
    poultryMarketStatisticsService,
    marketAccessRepository,
    marketAccessService,
    conversationRepository,
    messageRepository,
    chatService,
    aiSettingsRepository,
    aiSettingsService,
    consultationRepository,
    inquiryRepository,
    supportRepository,
    consultationService,
    inquiryService,
    supportService,
    subscriptionInfoService,
    vetServiceMedia,
    vetServiceListingRepository,
    vetServiceRequestRepository,
    vetServiceOfferRepository,
    vetServiceListingRequestRepository,
    vetServiceListingService,
    vetServiceRequestService,
    vetServiceOfferService,
    vetServiceListingRequestService,
    vetJobMedia,
    vetJobOfferRepository,
    vetJobSeekerProfileRepository,
    vetJobApplicationRepository,
    vetJobOfferService,
    vetJobSeekerProfileService,
    vetJobApplicationService,
    vetCourseMedia,
    vetCourseRepository,
    vetCourseRegistrationRepository,
    vetCourseService,
    vetCourseRegistrationService,
    syndicateMedia,
    syndicateDetailsRepository,
    syndicateAnnouncementRepository,
    syndicateSubmissionRepository,
    syndicateService,
    syndicateAnnouncementService,
    syndicateSubmissionService,
    syndicateRegistrationRepository,
    syndicateMemberService,
    syndicateServiceItems,
    userNameDirectory: new UserNameDirectory(db),
    chatRoomRepository,
    chatRoomService,
    reportRepository,
    reportService,
    objectStorage,
    contentRepository,
    contentFileRepository,
    categoryRepository,
    contentService,
    categoryService,
    tipRepository,
    tipEngagementRepository,
    tipService,
    newsRepository,
    newsBookmarkRepository,
    newsService,
    searchService,
    adCampaignRepository,
    adSlideRepository,
    advertisementService,
    homeSectionImageRepository,
    homeSectionImageService,
    sectionVisibilityService,
    featuredOrganizationRepository,
    featuredOrganizationService,
    supervisorRepository,
    pushProvider,
    pushNotificationService,
    emailProvider,
    emailService,
    deviceTokenRepository,
    notificationRepository,
    preferenceRepository,
    notificationPolicy,
    notificationService,
    notificationVideoLinkService,
    notificationEventHandler,
    veterinarianApprovalEmailHandler,
    subscriptionExpiryNotifier,
    vaccinationDueNotifier,
    farmAppointmentDueNotifier,
    adminDashboardService,
    authenticate,
    authenticatePendingOk,
    authorization,
  };
}
