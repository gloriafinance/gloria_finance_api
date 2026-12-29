import { describe, expect, it, mock, spyOn } from "bun:test"
import {
  AccountType,
  AvailabilityAccount,
  FinancialConcept,
} from "@/FinanceConfig/domain"
import { Bank } from "@/Banking/domain/Bank"
import { ManageMcpIncomeOperation } from "@/Financial/applications/financeRecord/ManageMcpIncomeOperation"
import {
  McpIncomeOperation,
  McpIncomeOperationStatus,
} from "@/Financial/domain/McpIncomeOperation"
import { DatabaseTransaction } from "@/Shared/adapter"
import {
  MCP_INCOME_TOOL_POLICY,
  MCP_INCOME_RECORD_TOOL_POLICY,
  MCP_INCOME_BANK_TOOL_POLICY,
} from "@/SecuritySystem/infrastructure/mcp/McpIncomeToolPolicy"
import { incomeConfirmationPage } from "@/SecuritySystem/infrastructure/mcp/McpIncomeConfirmationPage"

const reference = {
  userId: "synthetic-user",
  churchId: "synthetic-church",
  clientId: "synthetic-client",
  grantId: "synthetic-grant",
}
function fixture(bank = true) {
  const draft = McpIncomeOperation.create(
    reference,
    {
      availabilityAccountId: "account",
      accountName: "Account",
      financialConceptId: "concept",
      financialConceptName: "Tithes",
      amount: 200,
      symbol: "R$",
      date: new Date("2026-12-06"),
      ...(bank && { bankId: "manual-bank" }),
    },
    new Date()
  )
  const data = draft.toPrimitives()
  let operation = draft
  let voucher: string | undefined
  let connected = false
  let revoked = false
  const one = mock(async (filter: Record<string, unknown>) =>
    Object.entries(filter).every(
      ([key, value]) =>
        operation.toPrimitives()[key as keyof typeof data] === value
    )
      ? operation
      : null
  )
  const account = AvailabilityAccount.fromPrimitives({
    churchId: reference.churchId,
    availabilityAccountId: "account",
    accountName: "Account",
    accountType: bank ? AccountType.BANK : AccountType.CASH,
    symbol: "R$",
    active: true,
    ...(bank && { source: { bankId: "manual-bank" } }),
  })
  const concept = FinancialConcept.fromPrimitives({
    churchId: reference.churchId,
    financialConceptId: "concept",
    name: "Tithes",
  })
  const authorize = mock(
    async (_actor: unknown, _binding: unknown, _requirement: unknown) => {
      if (revoked) throw new Error("Revoked")
    }
  )
  const bankOne = mock(async () =>
    Bank.fromPrimitives({
      bankId: "manual-bank",
      churchId: reference.churchId,
      active: true,
      ...(connected && { provider: "ASAAS" }),
    })
  )
  const claim = mock(
    async (_operation: unknown, confirmedAt: Date, _tx: unknown) => {
      if (operation.statusAt(confirmedAt) !== McpIncomeOperationStatus.PENDING)
        return false
      operation = McpIncomeOperation.fromPrimitives({
        ...data,
        status: McpIncomeOperationStatus.CONFIRMED,
        receipt: { financialRecordId: data.financialRecordId, confirmedAt },
      })
      return true
    }
  )
  const create = mock(async (args: { voucher?: string }, _tx: unknown) => {
    voucher = args.voucher
    return { getVoucher: () => voucher }
  })
  const record = mock(async () => ({ getVoucher: () => voucher }))
  const remove = mock(async (_path: string) => {})
  const upload = mock(async () => "synthetic-voucher")
  const management = new ManageMcpIncomeOperation(
    { one, confirmPending: claim } as never,
    { execute: async () => ({ ...reference, name: "Synthetic" }) } as never,
    { authorizeHuman: authorize } as never,
    MCP_INCOME_TOOL_POLICY,
    { one: async () => account } as never,
    { one: async () => concept } as never,
    { execute: create } as never,
    { one: bankOne },
    { one: record } as never,
    { deleteFile: remove },
    MCP_INCOME_RECORD_TOOL_POLICY,
    MCP_INCOME_BANK_TOOL_POLICY
  )
  const attachment = { upload, signal: new AbortController().signal }
  return {
    management,
    data,
    authorize,
    claim,
    create,
    record,
    remove,
    upload,
    attachment,
    bankOne,
    revoke: () => {
      revoked = true
    },
    connectProvider: () => {
      connected = true
    },
    operation: () => operation,
  }
}
describe("MCP income original receipt", () => {
  it("does not upload or claim BANK for wrong grant, old scope, missing file, integrated bank or first-party", async () => {
    const f = fixture()
    await expect(
      f.management.confirmDelegated(
        { ...reference, clientId: "other" },
        f.data.operationId,
        true,
        f.attachment
      )
    ).rejects.toThrow()
    await expect(
      f.management.confirmDelegated(
        reference,
        f.data.operationId,
        false,
        f.attachment
      )
    ).rejects.toThrow()
    await expect(
      f.management.confirmDelegated(reference, f.data.operationId, true)
    ).rejects.toThrow()
    await expect(
      f.management.confirm(reference.userId, f.data.operationId)
    ).rejects.toThrow()
    const page = await incomeConfirmationPage(
      await f.management.preview(reference.userId, f.data.operationId),
      "es",
      "/income-confirmation",
      "/login",
      f.data.operationId
    ).text()
    expect(page).toContain("comprobante")
    expect(page).not.toContain('data-operation="confirm"')
    f.connectProvider()
    await expect(
      f.management.confirmDelegated(
        reference,
        f.data.operationId,
        true,
        f.attachment
      )
    ).rejects.toThrow()
    expect(f.upload).not.toHaveBeenCalled()
    expect(f.claim).not.toHaveBeenCalled()
    expect(f.create).not.toHaveBeenCalled()
  })
  it("does not register on failed transfer or revoked grant after upload, removes known uncommitted voucher", async () => {
    const f = fixture()
    f.upload.mockRejectedValueOnce(new Error("Receipt unavailable"))
    await expect(
      f.management.confirmDelegated(
        reference,
        f.data.operationId,
        true,
        f.attachment
      )
    ).rejects.toThrow()
    f.upload.mockImplementation(async () => {
      f.revoke()
      return "temporary"
    })
    await expect(
      f.management.confirmDelegated(
        reference,
        f.data.operationId,
        true,
        f.attachment
      )
    ).rejects.toThrow("Revoked")
    expect(f.remove).toHaveBeenCalledWith("temporary")
    expect(f.create).not.toHaveBeenCalled()
    expect(f.claim).not.toHaveBeenCalled()
  })
  it("passes voucher to the existing ledger/claim transaction and returns exact replay without reupload", async () => {
    const f = fixture()
    const tx = {} as never
    const run = spyOn(DatabaseTransaction, "run").mockImplementation(
      async (callback) => callback(tx)
    )
    try {
      const result = await f.management.confirmDelegated(
        reference,
        f.data.operationId,
        true,
        f.attachment
      )
      expect(result.status).toBe(McpIncomeOperationStatus.CONFIRMED)
      expect(result.voucherAttached).toBe(true)
      expect(f.create).toHaveBeenCalledWith(
        expect.objectContaining({
          financialRecordId: f.data.financialRecordId,
          voucher: "synthetic-voucher",
          status: "CLEARED",
          amount: 200,
        }),
        tx
      )
      expect(f.claim).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Date),
        tx
      )
      expect(f.authorize).toHaveBeenCalledWith(
        expect.anything(),
        reference,
        MCP_INCOME_BANK_TOOL_POLICY
      )
      const replay = await f.management.confirmDelegated(
        reference,
        f.data.operationId,
        true,
        f.attachment
      )
      expect(replay).toEqual(result)
      expect(f.upload).toHaveBeenCalledTimes(1)
      expect(f.create).toHaveBeenCalledTimes(1)
      expect(f.remove).not.toHaveBeenCalled()
      f.revoke()
      await expect(
        f.management.confirmDelegated(
          reference,
          f.data.operationId,
          true,
          f.attachment
        )
      ).rejects.toThrow()
      expect(f.upload).toHaveBeenCalledTimes(1)
    } finally {
      run.mockRestore()
    }
  })
  it("keeps CASH first-party confirmation and delegates CASH optionally without a voucher", async () => {
    const tx = {} as never
    const run = spyOn(DatabaseTransaction, "run").mockImplementation(
      async (callback) => callback(tx)
    )
    try {
      const f = fixture(false)
      const result = await f.management.confirmDelegated(
        reference,
        f.data.operationId,
        false
      )
      expect(result.status).toBe(McpIncomeOperationStatus.CONFIRMED)
      expect(result.voucherAttached).toBe(false)
      expect(f.create.mock.calls[0]?.[0]).not.toHaveProperty("voucher")
      expect(f.bankOne).not.toHaveBeenCalled()
      const old = fixture(false)
      expect(
        (await old.management.confirm(reference.userId, old.data.operationId))
          .status
      ).toBe(McpIncomeOperationStatus.CONFIRMED)
      expect(old.create).toHaveBeenCalledTimes(1)
      const withFile = fixture(false)
      expect(
        (
          await withFile.management.confirmDelegated(
            reference,
            withFile.data.operationId,
            false,
            withFile.attachment
          )
        ).voucherAttached
      ).toBe(true)
    } finally {
      run.mockRestore()
    }
  })
})
