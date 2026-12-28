import { Bank, type IBankRepository } from "@/Banking/domain"
import { CreateAvailabilityAccount } from "@/FinanceConfig/applications/availabilityAccount/CreateAvailabilityAccount"
import {
  AccountType,
  type IAvailabilityAccountRepository,
} from "@/FinanceConfig/domain"

describe("CreateAvailabilityAccount", () => {
  it("persists the supplied initial balance", async () => {
    const upsert = jest.fn().mockResolvedValue(undefined)
    const one = jest.fn().mockResolvedValue(null)
    const repository = {
      upsert,
      one,
    } as unknown as IAvailabilityAccountRepository
    const bank = Bank.fromPrimitives({
      bankId: "bank-1",
      churchId: "church-1",
      name: "Conta Asaas",
    })
    const banks = {
      one: jest.fn().mockResolvedValue(bank),
    } as unknown as IBankRepository

    await new CreateAvailabilityAccount(repository, banks).execute({
      churchId: "church-1",
      accountName: "Conta Asaas",
      active: true,
      accountType: AccountType.BANK,
      symbol: "R$",
      source: "bank-1",
      balance: 0.41,
    })

    expect(one).toHaveBeenCalledWith({ "source.bankId": "bank-1" })
    expect(upsert).toHaveBeenCalledTimes(1)
    expect(upsert.mock.calls[0][0].toPrimitives()).toMatchObject({
      balance: 0.41,
      lastUpdate: null,
    })
  })
})
