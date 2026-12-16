export enum QueueName {
  CreateFinancialRecordJob = "CreateFinancialRecordJob",
  UpdateFinancialRecordJob = "UpdateFinancialRecordJob",

  CreateUserForMemberJob = "CreateUserForMemberJob",

  SendMailJob = "SendMailJob",

  TelegramNotificationJob = "TelegramNotificationJob",

  ProcessInventoryFromFileJob = "ProcessInventoryFromFileJob",
  ImportBankStatementJob = "ImportBankStatementJob",

  OnboardingCustomerJob = "OnboardingCustomerJob",
  BootstrapPermissionsJob = "BootstrapPermissionsJob",

  RebuildAvailabilityMasterAccountJob = "RebuildAvailabilityMasterAccountJob",

  RebuildCostCenterMasterJob = "RebuildCostCenterMasterJob",

  PurchasesEvent = "PurchasesEvent",

  NotifyFCMJob = "NotifyFCMJob",
  IncomeStatementJob = "IncomeStatementJob",
  DREJob = "DREJob",
  GenerateDevotionalJob = "GenerateDevotionalJob",
  SendScheduledDevotionalJob = "SendScheduledDevotionalJob",
}
