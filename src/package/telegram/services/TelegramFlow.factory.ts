import { UserMongoRepository } from "@/SecuritySystem/infrastructure"
import { AuthorizationService } from "@/SecuritySystem/applications/rbac/AuthorizationService"
import { PermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/PermissionMongoRepository"
import { RolePermissionMongoRepository } from "@/SecuritySystem/infrastructure/persistence/RolePermissionMongoRepository"
import { UserAssignmentMongoRepository } from "@/SecuritySystem/infrastructure/persistence/UserAssignmentMongoRepository"
import { CacheProviderService } from "@/Shared/infrastructure"
import {
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import {
  AvailabilityAccountMongoRepository,
  FinancialConfigurationMongoRepository,
  FinancialConceptMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { QueueRegistry } from "@/package/queue/infrastructure/QueueRegistry"
import { TelegramChatBotService } from "./ChatBot.service"
import { TelegramSessionService } from "./TelegramSession.service"
import { TelegramAccessService } from "./TelegramAccess.service"
import { TelegramLanguageService } from "./TelegramLanguage.service"
import { FinancialTools } from "./chatbot/FinancialTools"
import { TelegramFlowService } from "./TelegramFlow.service"
import type { TelegramSession } from "../types/TelegramFlow.type"

export const TELEGRAM_ASSISTANCE_JOB = "TelegramAssistanceJob"

export const buildTelegramAccess = () =>
  new TelegramAccessService(
    UserMongoRepository.getInstance(),
    AuthorizationService.getInstance(
      UserAssignmentMongoRepository.getInstance(),
      RolePermissionMongoRepository.getInstance(),
      PermissionMongoRepository.getInstance(),
      CacheProviderService.getInstance()
    )
  )

export const buildTelegramLanguage = () =>
  new TelegramLanguageService(
    MemberMongoRepository.getInstance(),
    ChurchMongoRepository.getInstance()
  )

export const buildTelegramCatalogs = () =>
  new FinancialTools(
    FinancialConfigurationMongoRepository.getInstance(),
    AvailabilityAccountMongoRepository.getInstance(),
    FinancialConceptMongoRepository.getInstance()
  )

export async function dispatchTelegramAssistance(
  session: TelegramSession
): Promise<void> {
  const queue = QueueRegistry.getInstance().getQueue(TELEGRAM_ASSISTANCE_JOB)
  if (!queue) throw new Error("Telegram Assistance queue unavailable")
  // Await Redis acknowledgement, unlike QueueService.dispatch's fire-and-forget contract.
  await queue.add(TELEGRAM_ASSISTANCE_JOB, session, {
    jobId: session.sessionId,
    attempts: 3,
    backoff: { type: "exponential", delay: 5000 },
    removeOnComplete: { age: 172800 },
    removeOnFail: { age: 604800 },
  })
}

let telegramFlow: TelegramFlowService | undefined

export function getTelegramFlow(): TelegramFlowService {
  telegramFlow ??= new TelegramFlowService(
    TelegramSessionService.getInstance(),
    buildTelegramAccess(),
    buildTelegramLanguage(),
    buildTelegramCatalogs(),
    new TelegramChatBotService(),
    dispatchTelegramAssistance
  )
  return telegramFlow
}
