import { Logger } from "@/Shared/adapter"
import type { DatabaseTransactionContext } from "@/Shared/adapter"
import {
  AccountPayable,
  type AccountPayableRequest,
  type IAccountPayableRepository,
  type ISupplierRepository,
} from "@/AccountsPayable/domain"
import { SupplierNotFound } from "@/AccountsPayable/domain/exceptions/SupplierNotFound"

export class CreateAccountPayable {
  private logger = Logger(CreateAccountPayable.name)

  constructor(
    private readonly accountPayableRepository: IAccountPayableRepository,
    private readonly supplierRepository: ISupplierRepository
  ) {}

  async execute(
    args: AccountPayableRequest,
    transaction?: DatabaseTransactionContext
  ): Promise<AccountPayable> {
    this.logger.info(`Start Create Account Payable`, args)

    const supplier = await this.supplierRepository.one(
      {
        supplierId: args.supplierId,
      },
      { transaction }
    )

    if (!supplier) {
      throw new SupplierNotFound()
    }

    const accountPayable = AccountPayable.create({
      ...args,
      supplier: {
        supplierId: supplier.getSupplierId(),
        supplierType: supplier.getType(),
        supplierDNI: supplier.getDNI(),
        name: supplier.getName(),
        phone: supplier.getPhone(),
      },
    })

    await this.accountPayableRepository.upsert(accountPayable, transaction)

    this.logger.info(`CreateAccountPayable finish`)

    return accountPayable
  }
}
