import { CreateUserForMemberJob } from "./SecuritySystem/applications"
import {
  PasswordAdapter,
  UserMongoRepository,
} from "./SecuritySystem/infrastructure"
import { FinancialQueue } from "./Financial/infrastructure/Financal.queue"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence"
import { PatrimonyQueue } from "@/Patrimony/infrastructure/Patrimony.queue"
import { BankingQueue } from "@/Banking/infrastructure/Banking.queue"
import { SecuritySystemQueue } from "@/SecuritySystem/infrastructure/SecuritySystem.queue"
import { CustomerQueue } from "@/Customers/infrastructure/Customer.queue"
import { PurchasesQueue } from "@/Purchases/infrastructure/Purchases.queue"
import { NotifyFCMJob } from "@/PushNotifications/infrastructure/NotifyFCM.job"
import { NotificationMongoRepository } from "@/PushNotifications/infrastructure/persistence"
import { FCMNotificationService } from "@/PushNotifications/infrastructure/services/FCMNotification.service"
import type { IListQueue } from "@/package/queue/domain"
import { SendMailJob } from "./package/email/SendMail.job"
import { ReportQueue } from "@/Reports/infrastructure/http/jobs"
import { ChurchQueue } from "@/Church/infrastructure/Church.queue"
import { ScheduleQueue } from "@/Schedule/infrastructure/jobs/Schedule.job.ts"
import { MemberMongoRepository } from "@/Church/infrastructure"
import { QueueService } from "@/package/queue/infrastructure/QueueService"
import { TelegramNotificationJob } from "@/package/chatbot"
import { TelegramAssistanceNotificationJob } from "@/package/chatbot/jobs/TelegramAssistanceNotification.job"
import { TelegramAssistanceJob } from "@/package/chatbot/jobs/TelegramAssistance.job"
import { TELEGRAM_ASSISTANCE_JOB } from "@/package/chatbot/services/TelegramFlow.factory"
import { dispatchTelegramNotification } from "@/package/chatbot/services/TelegramNotificationDispatcher"

export const Queues = (): IListQueue[] => [
  ...BankingQueue({
    financialRecordRepository: FinanceRecordMongoRepository.getInstance(),
  }),
  ...FinancialQueue(),
  ...ChurchQueue(),
  ...PatrimonyQueue(),
  ...SecuritySystemQueue(),
  ...CustomerQueue(),
  ...PurchasesQueue(),
  ...ReportQueue(),
  ...ScheduleQueue(),
  {
    name: CreateUserForMemberJob.name,
    useClass: CreateUserForMemberJob,
    inject: [
      UserMongoRepository.getInstance(),
      new PasswordAdapter(),
      MemberMongoRepository.getInstance(),
      QueueService.getInstance(),
    ],
  },

  {
    name: SendMailJob.name,
    useClass: SendMailJob,
    inject: [],
    delay: 4,
  },
  {
    name: TelegramNotificationJob.name,
    useClass: TelegramNotificationJob,
    delay: 4,
  },
  {
    name: TelegramAssistanceNotificationJob.name,
    useClass: TelegramAssistanceNotificationJob,
    delay: 4,
    scheduler: {
      pattern: "*/1 * * * *",
      tz: "UTC",
    },
  },
  {
    name: TELEGRAM_ASSISTANCE_JOB,
    useClass: TelegramAssistanceJob,
    inject: [{ notify: dispatchTelegramNotification }],
  },
  {
    name: NotifyFCMJob.name,
    useClass: NotifyFCMJob,
    inject: [
      MemberMongoRepository.getInstance(),
      NotificationMongoRepository.getInstance(),
      FCMNotificationService.getInstance(),
    ],
    delay: 4,
  },
]
