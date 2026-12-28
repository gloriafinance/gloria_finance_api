import { BankNotFound } from "@/Banking/domain"
import type {
  IBankRepository,
  IMovementBankRepository,
  MovementBankRequest,
} from "@/Banking/domain"
import { MovementBank } from "@/Banking/domain"
import type { DatabaseTransactionContext } from "@/Shared/adapter"

export class RegisterBankMovement {
  constructor(
    private readonly movementBankRepository: IMovementBankRepository,
    private readonly bankRepository: IBankRepository
  ) {}

  async execute(
    args: MovementBankRequest,
    transaction: DatabaseTransactionContext
  ): Promise<void> {
    const bank = await this.bankRepository.one(
      { churchId: args.churchId, bankId: args.bankId },
      { transaction }
    )

    if (
      !bank ||
      bank.getChurchId() !== args.churchId ||
      bank.getBankId() !== args.bankId
    ) {
      throw new BankNotFound()
    }

    const movementBank = MovementBank.create(
      args.amount,
      args.bankingOperation,
      args.concept,
      bank,
      args.createdAt ? new Date(args.createdAt) : undefined
    )

    await this.movementBankRepository.upsert(movementBank, transaction)
  }
}
