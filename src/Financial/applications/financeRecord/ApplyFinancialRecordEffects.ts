import type { IAvailabilityAccountMasterRepository } from "@/Financial/domain/interfaces"
import type { ICostCenterMasterRepository } from "@/Financial/domain/interfaces"
import type { IAvailabilityAccountRepository } from "@/FinanceConfig/domain/interfaces"
import type { IFinancialConfigurationRepository } from "@/FinanceConfig/domain"
import type { IBankRepository } from "@/Banking/domain/interfaces/BankRepository.interface"
import type { IMovementBankRepository } from "@/Banking/domain/interfaces/MovementBankRepository.interface"
import { TypeBankingOperation } from "@/Banking/domain"
import { RegisterBankMovement } from "@/Banking/applications/RegisterBankMovement"
import {
  AccountType,
  ConceptType,
  FinanceRecord,
  FinancialRecordType,
  TypeOperationMoney,
  type AvailabilityAccount,
} from "@/Financial/domain"
import { GenericException } from "@/Shared/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import { UpdateAvailabilityAccountBalance } from "./UpdateAvailabilityAccountBalance"
import { UpdateAvailabilityAccountMaster } from "../UpdateAvailabilityAccountMaster"
import { UpdateCostCenterMaster } from "./UpdateCostCenterMaster"
import {
  resolveAccountingPeriod,
  type FinancialAccountingPeriod,
} from "../helpers/FinancialAccountingPeriod"

type AccountMovementInput = {
  churchId: string
  account: AvailabilityAccount
  amount: number
  operationType: TypeOperationMoney
  concept: string
  occurredAt: Date
  period: FinancialAccountingPeriod
}

export class ApplyFinancialRecordEffects {
  private readonly updateAvailabilityAccountBalance: UpdateAvailabilityAccountBalance
  private readonly updateAvailabilityAccountMaster: UpdateAvailabilityAccountMaster
  private readonly updateCostCenterMaster: UpdateCostCenterMaster
  private readonly registerBankMovement: RegisterBankMovement

  constructor(
    private readonly availabilityAccountRepository: IAvailabilityAccountRepository,
    availabilityAccountMasterRepository: IAvailabilityAccountMasterRepository,
    financialConfigurationRepository: IFinancialConfigurationRepository,
    costCenterMasterRepository: ICostCenterMasterRepository,
    movementBankRepository: IMovementBankRepository,
    bankRepository: IBankRepository
  ) {
    this.updateAvailabilityAccountBalance =
      new UpdateAvailabilityAccountBalance(availabilityAccountRepository)
    this.updateAvailabilityAccountMaster = new UpdateAvailabilityAccountMaster(
      availabilityAccountMasterRepository
    )
    this.updateCostCenterMaster = new UpdateCostCenterMaster(
      financialConfigurationRepository,
      costCenterMasterRepository
    )
    this.registerBankMovement = new RegisterBankMovement(
      movementBankRepository,
      bankRepository
    )
  }

  async applyAccountMovement(
    input: AccountMovementInput,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    const accountId = input.account.getAvailabilityAccountId()
    if (
      typeof input.churchId !== "string" ||
      !input.churchId ||
      typeof accountId !== "string" ||
      !accountId ||
      input.account.getChurchId() !== input.churchId
    ) {
      throw new GenericException("Availability account ownership mismatch")
    }
    const current = await this.availabilityAccountRepository.one(
      { churchId: input.churchId, availabilityAccountId: accountId },
      { transaction }
    )
    if (
      !current ||
      current.getChurchId() !== input.churchId ||
      current.getAvailabilityAccountId() !== accountId ||
      current.getType() !== input.account.getType() ||
      (current.getType() === AccountType.BANK &&
        current.getSource()?.bankId !== input.account.getSource()?.bankId)
    ) {
      throw new GenericException(
        "Availability account ownership or bank binding mismatch"
      )
    }

    const amount = Math.abs(Number(input.amount))

    await this.updateAvailabilityAccountBalance.execute(
      input.account,
      amount,
      input.operationType,
      input.occurredAt,
      transaction
    )

    await this.updateAvailabilityAccountMaster.execute(
      input.account,
      amount,
      input.operationType,
      input.period,
      transaction
    )

    if (input.account.getType() !== AccountType.BANK) {
      return
    }

    const bankId = input.account.getSource()?.bankId
    if (!bankId) {
      throw new GenericException(
        `Availability account ${input.account.getAvailabilityAccountId()} has no bank source`
      )
    }

    await this.registerBankMovement.execute(
      {
        amount,
        bankingOperation:
          input.operationType === TypeOperationMoney.MONEY_OUT
            ? TypeBankingOperation.WITHDRAWAL
            : TypeBankingOperation.DEPOSIT,
        concept: input.concept,
        bankId,
        churchId: input.churchId,
        createdAt: input.occurredAt,
      },
      transaction
    )
  }

  async applyRealization(
    financialRecord: FinanceRecord,
    availabilityAccount: AvailabilityAccount | undefined,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    if (!financialRecord.isSettled()) {
      return
    }

    const amount = Math.abs(financialRecord.getAmount())
    const concept = financialRecord.getFinancialConcept()
    if (
      !concept ||
      concept.getChurchId() !== financialRecord.getChurchId() ||
      !availabilityAccount ||
      availabilityAccount.getAvailabilityAccountId() !==
        financialRecord.getAvailabilityAccountId() ||
      availabilityAccount.getChurchId() !== financialRecord.getChurchId()
    ) {
      throw new GenericException("Financial record ownership mismatch")
    }
    const operationType =
      concept.getType() === ConceptType.INCOME
        ? TypeOperationMoney.MONEY_IN
        : TypeOperationMoney.MONEY_OUT
    const period = resolveAccountingPeriod(
      financialRecord.getDate(),
      financialRecord.getRecurringCompetence()
    )

    await this.applyAccountMovement(
      {
        churchId: financialRecord.getChurchId(),
        account: availabilityAccount,
        amount,
        operationType,
        concept: concept.getName(),
        occurredAt: financialRecord.getDate(),
        period,
      },
      transaction
    )

    const costCenter = financialRecord.getCostCenter()
    if (!costCenter) {
      return
    }

    await this.updateCostCenterMaster.execute(
      {
        churchId: financialRecord.getChurchId(),
        costCenterId: costCenter.costCenterId,
        amount,
        operation: "add",
        symbol:
          availabilityAccount?.getSymbol() ??
          financialRecord.getAvailabilityAccount().symbol,
        period,
        lastMove: financialRecord.getDate(),
      },
      transaction
    )
  }

  async applyCancellation(
    financialRecord: FinanceRecord,
    availabilityAccount: AvailabilityAccount,
    cancellationDate: Date,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    if (
      availabilityAccount.getAvailabilityAccountId() !==
        financialRecord.getAvailabilityAccountId() ||
      availabilityAccount.getChurchId() !== financialRecord.getChurchId()
    ) {
      throw new GenericException("Financial record ownership mismatch")
    }
    const amount = Math.abs(financialRecord.getAmount())
    const operationType =
      financialRecord.getType() === FinancialRecordType.INCOME
        ? TypeOperationMoney.MONEY_OUT
        : TypeOperationMoney.MONEY_IN
    const period = resolveAccountingPeriod(cancellationDate)

    await this.applyAccountMovement(
      {
        churchId: financialRecord.getChurchId(),
        account: availabilityAccount,
        amount,
        operationType,
        concept: `Reversão do movimento ${financialRecord.getFinancialRecordId()}`,
        occurredAt: cancellationDate,
        period,
      },
      transaction
    )

    const costCenterId = financialRecord.getCostCenterId()
    if (
      financialRecord.getType() !== FinancialRecordType.OUTGO ||
      !costCenterId
    ) {
      return
    }

    await this.updateCostCenterMaster.execute(
      {
        churchId: financialRecord.getChurchId(),
        costCenterId,
        amount,
        operation: "subtract",
        symbol:
          availabilityAccount.getSymbol() ??
          financialRecord.getAvailabilityAccount().symbol,
        period,
        lastMove: cancellationDate,
      },
      transaction
    )
  }
}
