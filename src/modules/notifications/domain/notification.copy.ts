import type { NotificationType } from './notification.constants.js';

/**
 * Stored / pushed notification text, per type, in the app's default language
 * (Arabic — `mobile/src/constants/config.ts` `DEFAULT_LANGUAGE`). The user's
 * language is not persisted server-side, so this is what the OS shows for a
 * push. The mobile client re-renders the in-app inbox from its own i18n
 * catalogue keyed by `type` (`notifications:types.<TYPE>`), falling back to
 * these strings — so the inbox follows the device language.
 *
 * Deliberately generic: no names, no message / consultation / medical content
 * — the user opens the app to see private details.
 */
export const NOTIFICATION_COPY: Record<NotificationType, { title: string; body: string }> = {
  // account
  ACCOUNT_STATUS_CHANGED: { title: 'تحديث حالة الحساب', body: 'تم تحديث حالة حسابك.' },
  PET_OWNER_REGISTRATION_COMPLETED: {
    title: 'مرحباً بك في بيطري',
    body: 'تم تفعيل حسابك بنجاح، يمكنك الآن استخدام جميع خدمات التطبيق.',
  },
  // veterinarian approval
  VETERINARIAN_APPLICATION_SUBMITTED: {
    title: 'طلب تسجيل طبيب بيطري جديد',
    body: 'قدّم طبيب بيطري طلب تسجيل بانتظار المراجعة.',
  },
  VETERINARIAN_APPROVED: {
    title: 'تمت الموافقة على حسابك',
    body: 'تمت الموافقة على طلب تسجيلك كطبيب بيطري.',
  },
  VETERINARIAN_REJECTED: {
    title: 'لم تتم الموافقة على طلبك',
    body: 'تم رفض طلب تسجيلك كطبيب بيطري. اطّلع على التفاصيل في التطبيق.',
  },
  // organizations
  ORGANIZATION_SUBMITTED: {
    title: 'طلب تسجيل منشأة جديد',
    body: 'تم تسجيل منشأة جديدة بانتظار الموافقة.',
  },
  ORGANIZATION_APPROVED: { title: 'تمت الموافقة على منشأتك', body: 'تمت الموافقة على منشأتك.' },
  ORGANIZATION_REJECTED: {
    title: 'لم تتم الموافقة على منشأتك',
    body: 'تم رفض طلب تسجيل منشأتك.',
  },
  ORGANIZATION_SUSPENDED: { title: 'تم تعليق منشأتك', body: 'تم تعليق منشأتك.' },
  ORGANIZATION_ACTIVATED: { title: 'تمت إعادة تفعيل منشأتك', body: 'تمت إعادة تفعيل منشأتك.' },
  ORGANIZATION_DEACTIVATED: { title: 'تم إيقاف منشأتك', body: 'تم إيقاف منشأتك.' },
  ORGANIZATION_MEMBER_ADDED: { title: 'تمت إضافتك إلى منشأة', body: 'تمت إضافتك عضوًا في منشأة.' },
  ORGANIZATION_MEMBER_REMOVED: {
    title: 'تمت إزالتك من منشأة',
    body: 'تمت إزالتك من إحدى المنشآت.',
  },
  ORGANIZATION_ROLE_CHANGED: {
    title: 'تغيير دورك في المنشأة',
    body: 'تم تحديث دورك أو حالة عضويتك في إحدى المنشآت.',
  },
  ORGANIZATION_SUPERVISOR_ASSIGNED: {
    title: 'تعيين مشرف',
    body: 'تم تعيينك مشرفًا في إحدى المنشآت.',
  },
  SYSTEM_SUPERVISOR_ASSIGNED: { title: 'تعيين مشرف', body: 'تم تعيينك مشرفًا في النظام.' },
  // subscriptions
  SUBSCRIPTION_UPDATED: { title: 'تحديث الاشتراك', body: 'تم تحديث فترة اشتراك منشأتك.' },
  SUBSCRIPTION_EXPIRING: {
    title: 'اشتراكك يقترب من الانتهاء',
    body: 'سينتهي اشتراك منشأتك قريبًا. يمكنك طلب التجديد من التطبيق.',
  },
  SUBSCRIPTION_EXPIRED: {
    title: 'انتهى الاشتراك',
    body: 'انتهى اشتراك منشأتك. اطلب التجديد لمتابعة استخدام الخدمات.',
  },
  SUBSCRIPTION_RENEWAL_REQUESTED: {
    title: 'طلب تجديد اشتراك',
    body: 'أرسلت منشأة طلب تجديد اشتراك بانتظار المراجعة.',
  },
  SUBSCRIPTION_RENEWAL_APPROVED: {
    title: 'تمت الموافقة على التجديد',
    body: 'تمت الموافقة على طلب تجديد اشتراك منشأتك.',
  },
  SUBSCRIPTION_RENEWAL_REJECTED: {
    title: 'لم تتم الموافقة على التجديد',
    body: 'تم رفض طلب تجديد اشتراك منشأتك.',
  },
  // farms
  FARM_MEMBER_JOINED: { title: 'عضو جديد في الحقل', body: 'انضم عضو جديد إلى حقلك.' },
  FARM_APPOINTMENT_CREATED: { title: 'موعد جديد', body: 'تمت إضافة موعد جديد في الحقل.' },
  FARM_APPOINTMENT_ASSIGNED: {
    title: 'تم تعيينك لموعد',
    body: 'تم تعيينك طبيباً بيطرياً مسؤولاً عن موعد في الحقل.',
  },
  FARM_APPOINTMENT_DUE: { title: 'موعد اليوم في الحقل', body: 'لديك موعد مجدول اليوم في الحقل.' },
  // traders
  TRADER_APPLICATION_SUBMITTED: {
    title: 'طلب تسجيل تاجر جديد',
    body: 'قدّم مستخدم طلب تسجيل تاجر بانتظار المراجعة.',
  },
  TRADER_APPROVED: {
    title: 'تمت الموافقة على حساب التاجر',
    body: 'يمكنك الآن استخدام سوق الدواجن كتاجر.',
  },
  TRADER_REJECTED: { title: 'لم تتم الموافقة على طلب التاجر', body: 'تم رفض طلب تسجيلك كتاجر.' },
  TRADER_SUSPENDED: { title: 'تم تعليق حساب التاجر', body: 'تم تعليق حسابك كتاجر.' },
  TRADER_REACTIVATED: {
    title: 'تمت إعادة تفعيل حساب التاجر',
    body: 'تمت إعادة تفعيل حسابك كتاجر.',
  },
  // chat
  CHAT_MESSAGE_RECEIVED: { title: 'رسالة جديدة', body: 'لديك رسالة جديدة.' },
  // consultations / inquiries / support
  CONSULTATION_CREATED: { title: 'استشارة جديدة', body: 'تم تقديم استشارة جديدة.' },
  CONSULTATION_MESSAGE_RECEIVED: {
    title: 'رد جديد على استشارة',
    body: 'هناك رسالة جديدة في استشارة.',
  },
  CONSULTATION_CLOSED: { title: 'تم إغلاق الاستشارة', body: 'تم إغلاق استشارتك.' },
  CONSULTATION_REOPENED: {
    title: 'أُعيد فتح استشارتك',
    body: 'أعادت الإدارة فتح استشارتك، ويمكنك الآن متابعة المحادثة وإرسال رسائل جديدة.',
  },
  INQUIRY_CREATED: { title: 'استفسار جديد', body: 'تم تقديم استفسار جديد.' },
  INQUIRY_MESSAGE_RECEIVED: { title: 'رد جديد على استفسار', body: 'هناك رسالة جديدة في استفسار.' },
  INQUIRY_CLOSED: { title: 'تم إغلاق الاستفسار', body: 'تم إغلاق استفسارك.' },
  INQUIRY_REOPENED: {
    title: 'أُعيد فتح استفسارك',
    body: 'أعادت الإدارة فتح استفسارك، ويمكنك الآن متابعة المحادثة وإرسال رسائل جديدة.',
  },
  SUPPORT_CREATED: { title: 'رسالة دعم جديدة', body: 'تم إرسال رسالة دعم جديدة.' },
  SUPPORT_MESSAGE_RECEIVED: { title: 'رد جديد من الدعم', body: 'هناك رسالة جديدة في طلب الدعم.' },
  SUPPORT_CLOSED: { title: 'تم إغلاق طلب الدعم', body: 'تم إغلاق طلب الدعم الخاص بك.' },
  // veterinary services marketplace
  VET_SERVICE_LISTING_SUBMITTED: {
    title: 'خدمة جديدة للمراجعة',
    body: 'أرسل طبيب بيطري خدمة بانتظار الموافقة.',
  },
  VET_SERVICE_LISTING_APPROVED: { title: 'تمت الموافقة على خدمتك', body: 'أصبحت خدمتك منشورة.' },
  VET_SERVICE_LISTING_REJECTED: {
    title: 'لم تتم الموافقة على خدمتك',
    body: 'تحتاج خدمتك إلى تعديلات قبل نشرها.',
  },
  VET_SERVICE_REQUEST_SUBMITTED: {
    title: 'طلب خدمة جديد للمراجعة',
    body: 'أرسل مربٍّ طلب خدمة بانتظار الموافقة.',
  },
  VET_SERVICE_REQUEST_APPROVED: {
    title: 'تمت الموافقة على طلبك',
    body: 'أصبح طلب الخدمة منشورًا.',
  },
  VET_SERVICE_REQUEST_REJECTED: {
    title: 'لم تتم الموافقة على طلبك',
    body: 'يحتاج طلب الخدمة إلى تعديلات قبل نشره.',
  },
  VET_SERVICE_OFFER_RECEIVED: {
    title: 'عرض جديد على طلبك',
    body: 'قدّم طبيب بيطري عرضًا على طلبك.',
  },
  VET_SERVICE_OFFER_ACCEPTED: { title: 'تم قبول عرضك', body: 'تم قبول عرضك وفتح محادثة.' },
  VET_SERVICE_OFFER_REJECTED: { title: 'لم يتم قبول عرضك', body: 'اختار صاحب الطلب عرضًا آخر.' },
  VET_SERVICE_LISTING_REQUEST_RECEIVED: {
    title: 'طلب جديد على خدمتك',
    body: 'طلب أحد المستخدمين خدمتك.',
  },
  VET_SERVICE_LISTING_REQUEST_ACCEPTED: {
    title: 'تم قبول طلبك',
    body: 'قبل الطبيب طلبك وتم فتح محادثة.',
  },
  VET_SERVICE_LISTING_REQUEST_REJECTED: {
    title: 'تم رفض طلبك',
    body: 'اعتذر الطبيب عن طلب الخدمة.',
  },
  VET_SERVICE_DEAL_COMPLETED: { title: 'اكتملت الخدمة', body: 'تم إنهاء الخدمة.' },
  // courses & seminars
  VET_COURSE_SUBMITTED: {
    title: 'دورة/ندوة جديدة للمراجعة',
    body: 'أرسل طبيب بيطري دورة أو ندوة بانتظار الموافقة.',
  },
  VET_COURSE_APPROVED: {
    title: 'تمت الموافقة على الدورة/الندوة',
    body: 'أصبحت دورتك أو ندوتك منشورة.',
  },
  VET_COURSE_REJECTED: {
    title: 'لم تتم الموافقة على الدورة/الندوة',
    body: 'تحتاج دورتك أو ندوتك إلى تعديلات قبل نشرها.',
  },
  VET_COURSE_REGISTRATION_CONFIRMED: { title: 'تم تأكيد التسجيل', body: 'تم تأكيد تسجيلك.' },
  VET_COURSE_REGISTRATION_RECEIVED: {
    title: 'تسجيل جديد',
    body: 'سجّل مشارك جديد في دورتك أو ندوتك.',
  },
  VET_COURSE_REGISTRATION_APPROVED: {
    title: 'تم قبول تسجيلك',
    body: 'تمت الموافقة على تسجيلك في الدورة/الندوة.',
  },
  VET_COURSE_REGISTRATION_REJECTED: {
    title: 'لم يتم قبول تسجيلك',
    body: 'لم تتم الموافقة على تسجيلك في الدورة/الندوة.',
  },
  VET_COURSE_CAPACITY_REACHED: {
    title: 'اكتمل العدد',
    body: 'اكتمل عدد المقاعد في دورتك أو ندوتك.',
  },
  VET_COURSE_CANCELLED: { title: 'تم الإلغاء', body: 'تم إلغاء دورة أو ندوة سجّلت فيها.' },
  // jobs
  VET_JOB_OFFER_SUBMITTED: {
    title: 'إعلان وظيفة للمراجعة',
    body: 'تم إرسال إعلان وظيفة بانتظار الموافقة.',
  },
  VET_JOB_OFFER_APPROVED: {
    title: 'تمت الموافقة على إعلان الوظيفة',
    body: 'أصبح إعلان الوظيفة منشورًا.',
  },
  VET_JOB_OFFER_REJECTED: {
    title: 'لم تتم الموافقة على إعلان الوظيفة',
    body: 'يحتاج إعلان الوظيفة إلى تعديلات قبل نشره.',
  },
  VET_JOB_SEEKER_PROFILE_SUBMITTED: {
    title: 'ملف باحث عن عمل للمراجعة',
    body: 'تم إرسال ملف باحث عن عمل بانتظار الموافقة.',
  },
  VET_JOB_SEEKER_PROFILE_APPROVED: {
    title: 'تمت الموافقة على ملفك',
    body: 'أصبح ملفك كباحث عن عمل منشورًا.',
  },
  VET_JOB_SEEKER_PROFILE_REJECTED: {
    title: 'لم تتم الموافقة على ملفك',
    body: 'يحتاج ملفك كباحث عن عمل إلى تعديلات.',
  },
  VET_JOB_APPLICATION_RECEIVED: { title: 'طلب توظيف جديد', body: 'تقدّم أحدهم لوظيفتك.' },
  VET_JOB_APPLICATION_ACCEPTED: { title: 'تم قبول طلبك', body: 'تم قبول طلب التوظيف وفتح محادثة.' },
  VET_JOB_APPLICATION_REJECTED: { title: 'لم يتم قبول طلبك', body: 'تم رفض طلب التوظيف.' },
  // store orders
  STORE_ORDER_PLACED: { title: 'طلب شراء جديد', body: 'تم استلام طلب شراء جديد.' },
  STORE_ORDER_STATUS_CHANGED: { title: 'تحديث حالة الطلب', body: 'تم تحديث حالة طلبك.' },
  STORE_ORDER_SUBMITTED: {
    title: 'تم إرسال طلبك',
    body: 'استلم المتجر طلبك وسيتم مراجعته قريباً.',
  },
  STORE_ORDER_UPDATED: { title: 'تحديث على طلب', body: 'تم تحديث حالة أحد طلبات متجرك.' },
  // syndicates
  SYNDICATE_ANNOUNCEMENT_PUBLISHED: {
    title: 'إعلان جديد من النقابة',
    body: 'نشرت نقابة تتابعها إعلانًا جديدًا.',
  },
  SYNDICATE_SUBMISSION_CREATED: {
    title: 'طلب جديد للمراجعة',
    body: 'أرسل عضو طلبًا أو استفسارًا جديدًا.',
  },
  SYNDICATE_SUBMISSION_RESPONDED: {
    title: 'تم الرد على طلبك',
    body: 'ردّت النقابة على طلبك أو استفسارك.',
  },
  SYNDICATE_MEMBER_REGISTERED: {
    title: 'عضو جديد في النقابة',
    body: 'سجّل عضو جديد في النقابة.',
  },
  // content / admin
  CONTENT_PUBLISHED: { title: 'محتوى جديد', body: 'يتوفر محتوى جديد.' },
  ADMIN_ANNOUNCEMENT: { title: 'إعلان', body: 'لديك إعلان جديد.' },
  // animal publications
  PUBLICATION_SUBMITTED: {
    title: 'منشور جديد للمراجعة',
    body: 'تم إرسال منشور حيوان بانتظار الموافقة.',
  },
  PUBLICATION_APPROVED: { title: 'تمت الموافقة على منشورك', body: 'أصبح منشورك ظاهرًا للجميع.' },
  PUBLICATION_REJECTED: { title: 'لم تتم الموافقة على منشورك', body: 'تم رفض منشورك.' },
  PUBLICATION_ADOPTION_REQUESTED: {
    title: 'طلب تبنٍّ',
    body: 'هناك من يرغب في تبنّي حيوانك المعروض.',
  },
  PUBLICATION_MATING_REQUESTED: {
    title: 'طلب تزاوج',
    body: 'هناك من يرغب في التزاوج مع حيوانك المعروض.',
  },
  PUBLICATION_SIGHTING_REPORTED: {
    title: 'إبلاغ عن مشاهدة',
    body: 'أبلغ أحدهم عن مشاهدة حيوانك المفقود.',
  },
  // ownership transfer
  TRANSFER_REQUEST_RECEIVED: {
    title: 'طلب نقل ملكية',
    body: 'يرغب أحدهم في نقل ملكية حيوان إليك.',
  },
  TRANSFER_REQUEST_ACCEPTED: { title: 'تم قبول نقل الملكية', body: 'تم قبول طلب نقل الملكية.' },
  TRANSFER_REQUEST_REJECTED: { title: 'تم رفض نقل الملكية', body: 'تم رفض طلب نقل الملكية.' },
  // clinic appointments
  CLINIC_APPOINTMENT_REQUESTED: { title: 'طلب موعد جديد', body: 'طلب أحد المربين موعدًا.' },
  CLINIC_APPOINTMENT_CONFIRMED: { title: 'تم تأكيد الموعد', body: 'تم تأكيد موعدك.' },
  CLINIC_APPOINTMENT_REJECTED: { title: 'تم رفض الموعد', body: 'اعتذرت العيادة عن طلب الموعد.' },
  CLINIC_APPOINTMENT_RESCHEDULE_PROPOSED: {
    title: 'موعد بديل مقترح',
    body: 'اقترحت العيادة موعدًا مختلفًا.',
  },
  CLINIC_APPOINTMENT_CANCELLED: { title: 'تم إلغاء الموعد', body: 'تم إلغاء موعد.' },
  CLINIC_APPOINTMENT_COMPLETED: { title: 'اكتمل الموعد', body: 'تم تسجيل موعدك كمكتمل.' },
  CLINIC_APPOINTMENT_CREATED: { title: 'موعد جديد', body: 'حددت العيادة موعدًا لحيوانك.' },
  CLINIC_APPOINTMENT_REMINDER: { title: 'تذكير بموعد', body: 'لديك موعد قادم في العيادة.' },
  // Clinic Dashboard V36 — breeders / fields
  // Linking is immediate (no acceptance); the type keeps its historical name.
  CLINIC_LINK_REQUESTED: {
    title: 'تمت إضافتك إلى عيادة',
    body: 'أضافتك عيادة إلى سجلاتها. يمكنك متابعتها من "عياداتي".',
  },
  CLINIC_LINK_ACCEPTED: { title: 'تم قبول الربط', body: 'تم قبول طلب الربط مع العيادة.' },
  CLINIC_LINK_DECLINED: { title: 'تم رفض الربط', body: 'تم رفض طلب الربط مع العيادة.' },
  CLINIC_CLIENT_LEFT: { title: 'مغادرة العيادة', body: 'غادر أحد المربين أو الحقول العيادة.' },
  CLINIC_RECORD_SHARED: { title: 'سجل جديد من العيادة', body: 'شاركت العيادة سجلًا جديدًا معك.' },
  CLINIC_FIELD_MANAGE_CHANGED: {
    title: 'صلاحية إدارة الحقل',
    body: 'غيّر صاحب الحقل صلاحية عيادتك في إدارة الحقل.',
  },
  ORGANIZATION_POST_COMMENTED: {
    title: 'تعليق جديد على منشور',
    body: 'علّق أحد المستخدمين على منشور العيادة.',
  },
  ORGANIZATION_POST_COMMENT_REPLIED: {
    title: 'ردّت العيادة على تعليقك',
    body: 'ردّت العيادة على تعليقك على منشورها.',
  },
  OFFICE_LINK_REQUESTED: {
    title: 'تمت إضافتك إلى مكتب بيطري',
    body: 'ربط مكتب بيطري ملفك لديه بحسابك. يمكنك متابعته من "مكاتبي البيطرية".',
  },
  OFFICE_LINK_ACCEPTED: { title: 'تم قبول الربط', body: 'قبل الزبون ربط ملفه بحسابه.' },
  OFFICE_LINK_DECLINED: { title: 'تم رفض الربط', body: 'رفض الزبون طلب الربط.' },
  OFFICE_CUSTOMER_LEFT: { title: 'مغادرة زبون', body: 'غادر أحد الزبائن المكتب.' },
  CLIENT_ACCOUNT_UPDATED: {
    title: 'تحديث في حسابك',
    body: 'سُجّلت حركة جديدة في حسابك. افتح الديون لعرض التفاصيل.',
  },
  CLIENT_ACCOUNT_DUE: {
    title: 'موعد تسديد',
    body: 'حلّ موعد تسديد دين في حسابك. افتح الديون لعرض التفاصيل.',
  },
  CLIENT_ACCOUNT_DUE_ORG: {
    title: 'تسديد مستحق',
    body: 'حلّ موعد تسديد دين لأحد العملاء. افتح الحساب لعرض التفاصيل.',
  },
  VACCINATION_ADDED: { title: 'تم إضافة تطعيم جديد', body: 'أضافت العيادة تطعيمًا لحيوانك.' },
  VACCINATION_DUE: { title: 'تذكير بالتطعيم', body: 'حان موعد تطعيم حيوانك.' },
  REMINDER_ADDED: { title: 'تم إضافة تذكير جديد', body: 'أضافت العيادة تذكيرًا لحيوانك.' },
  REMINDER_DUE: { title: 'تذكير من العيادة', body: 'لديك تذكير لحيوانك من العيادة.' },
  MEDICAL_RECORD_ADDED: { title: 'سجل طبي جديد', body: 'أضافت العيادة سجلًا طبيًا لحيوانك.' },
  // Real title/body are sender-supplied (organizationBroadcastToFollowers);
  // this entry only satisfies the exhaustiveness check.
  ORGANIZATION_BROADCAST: {
    title: 'رسالة من منشأة تتابعها',
    body: 'أرسلت منشأة تتابعها رسالة.',
  },
  VETERINARY_OFFICE_PRODUCT_ADDED: {
    title: 'منتج جديد',
    body: 'أضاف مكتب أو شركة بيطرية تتابعها منتجًا جديدًا.',
  },
};

/**
 * Pet-care notifications to the owner, personalised with the pet + clinic
 * names. Identifies WHAT was added and WHERE — never diagnoses, treatments or
 * other medical content (push previews show on a locked screen).
 */
export const PET_CARE_BODY: Partial<
  Record<NotificationType, (clinic: string, pet: string) => string>
> = {
  VACCINATION_ADDED: (clinic, pet) => `أضافت ${clinic} تطعيمًا جديدًا لـ ${pet}.`,
  VACCINATION_DUE: (clinic, pet) => `تذكير من ${clinic}: حان موعد تطعيم ${pet}.`,
  REMINDER_ADDED: (clinic, pet) => `أضافت ${clinic} تذكيرًا جديدًا لـ ${pet}.`,
  REMINDER_DUE: (clinic, pet) => `لديك تذكير من ${clinic} بخصوص ${pet}.`,
  MEDICAL_RECORD_ADDED: (clinic, pet) => `أضافت ${clinic} سجلًا طبيًا جديدًا لـ ${pet}.`,
};
