import { AccountPayable, AccountPayableStatus } from "@/AccountsPayable/domain"
import { PayInstallment } from "@/Shared/applications"
import {
  AmountValue,
  InstallmentsStatus,
  PaymentAmountExceedsPending,
} from "@/Shared/domain"

const logger = {
  info: jest.fn(),
  debug: jest.fn(),
  error: jest.fn(),
}

type Installment = {
  installmentId: string
  amount: number
  amountPaid?: number
  amountPending?: number
  status?: InstallmentsStatus
}

const buildAccountPayable = (params: {
  amountTotal: number
  amountPaid?: number
  amountPending?: number
  status?: AccountPayableStatus
  installments?: Installment[]
}) =>
  AccountPayable.fromPrimitives({
    accountPayableId: "account-payable-1",
    churchId: "church-1",
    description: "Compra de materiales",
    amountTotal: params.amountTotal,
    amountPaid: params.amountPaid ?? 0,
    amountPending: params.amountPending ?? params.amountTotal,
    status: params.status ?? AccountPayableStatus.PENDING,
    installments: (params.installments ?? []).map((installment) => ({
      dueDate: new Date(),
      status: InstallmentsStatus.PENDING,
      ...installment,
    })),
    createdAt: new Date(),
    updatedAt: new Date(),
  })

const pay = (
  accountPayable: AccountPayable,
  installmentId: string,
  amount: number
) => {
  const installment = accountPayable.getInstallment(installmentId)
  if (!installment) {
    throw new Error(`installment ${installmentId} not found`)
  }

  const remaining = PayInstallment(installment, amount, logger)
  accountPayable.updateAmount(AmountValue.create(amount))

  return remaining
}

describe("AccountPayable settlement", () => {
  beforeEach(() => {
    jest.clearAllMocks()
  })

  it("marks the account as PAID when the last cent-based installment is paid", () => {
    const accountPayable = buildAccountPayable({
      amountTotal: 1000,
      installments: [
        { installmentId: "installment-1", amount: 333.33 },
        { installmentId: "installment-2", amount: 333.33 },
        { installmentId: "installment-3", amount: 333.34 },
      ],
    })

    pay(accountPayable, "installment-1", 333.33)
    pay(accountPayable, "installment-2", 333.33)
    pay(accountPayable, "installment-3", 333.34)

    expect(accountPayable.getStatus()).toBe(AccountPayableStatus.PAID)
    expect(accountPayable.getAmountPending()).toBe(0)
    expect(accountPayable.getAmountPaid()).toBe(1000)
  })

  it("settles the account when every installment is paid even if the balance carries a legacy residue", () => {
    const accountPayable = buildAccountPayable({
      amountTotal: 3240,
      amountPaid: 2690,
      amountPending: 550,
      status: AccountPayableStatus.PARTIAL,
      installments: [
        {
          installmentId: "installment-1",
          amount: 540,
          amountPaid: 540,
          amountPending: 0,
          status: InstallmentsStatus.PAID,
        },
        {
          installmentId: "installment-2",
          amount: 540,
          amountPaid: 500,
          amountPending: 0,
          status: InstallmentsStatus.PAID,
        },
        { installmentId: "installment-3", amount: 540 },
      ],
    })

    pay(accountPayable, "installment-3", 540)

    expect(accountPayable.getStatus()).toBe(AccountPayableStatus.PAID)
    expect(accountPayable.getAmountPending()).toBe(0)
  })

  it("keeps the account PARTIAL while an installment remains pending", () => {
    const accountPayable = buildAccountPayable({
      amountTotal: 1080,
      installments: [
        { installmentId: "installment-1", amount: 540 },
        { installmentId: "installment-2", amount: 540 },
      ],
    })

    pay(accountPayable, "installment-1", 540)

    expect(accountPayable.getStatus()).toBe(AccountPayableStatus.PARTIAL)
    expect(accountPayable.getAmountPending()).toBe(540)
    expect(accountPayable.getAmountPaid()).toBe(540)
  })

  it("still rejects an overpayment on an account without installments", () => {
    const accountPayable = buildAccountPayable({ amountTotal: 100 })

    expect(() => accountPayable.updateAmount(AmountValue.create(150))).toThrow(
      PaymentAmountExceedsPending
    )
    expect(accountPayable.getStatus()).toBe(AccountPayableStatus.PENDING)
    expect(accountPayable.getAmountPending()).toBe(100)
  })
})
