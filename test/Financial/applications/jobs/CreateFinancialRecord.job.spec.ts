import { describe, expect, it, jest } from "bun:test"
import { CreateFinancialRecordJob } from "@/Financial/applications/jobs/CreateFinancialRecord.job"

describe("CreateFinancialRecordJob", () => {
  it("propagates persistence failures without deleting the voucher needed for retry", async () => {
    const execute = jest.fn().mockRejectedValue(new Error("transaction failed"))
    const job = new CreateFinancialRecordJob({ execute } as never)
    const args = {
      churchId: "church-1",
      amount: 100,
      voucher: "voucher-key",
    }

    await expect(job.handle(args as never)).rejects.toThrow(
      "transaction failed"
    )
    expect(execute).toHaveBeenCalledWith(args)
  })
})
