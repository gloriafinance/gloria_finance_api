import PayAccountPayableValidator from "@/AccountsPayable/infrastructure/http/validators/PayAccountPayable.validator"

const makeResponse = () => ({
  status: jest.fn().mockReturnThis(),
  send: jest.fn(),
})

const basePayload = {
  accountPayableId: "account-payable-1",
  installmentId: "installment-1",
  availabilityAccountId: "availability-1",
  costCenterId: "cost-center-1",
  amount: 540,
}

describe("PayAccountPayable validator", () => {
  it("rejects an amount with sub-cent decimals before it reaches the payment", async () => {
    const response = makeResponse()
    const next = jest.fn()

    await PayAccountPayableValidator(
      { body: { ...basePayload, amount: 99.999 } } as never,
      response as never,
      next
    )

    expect(response.status).toHaveBeenCalledWith(422)
    expect(response.send).toHaveBeenCalledWith({
      amount: {
        message: "O valor deve ter no máximo duas casas decimais.",
        rule: "cent_precision",
      },
    })
    expect(next).not.toHaveBeenCalled()
  })

  it("accepts an amount expressed in cents", async () => {
    const response = makeResponse()
    const next = jest.fn()

    await PayAccountPayableValidator(
      { body: { ...basePayload, amount: "540.00" } } as never,
      response as never,
      next
    )

    expect(next).toHaveBeenCalledTimes(1)
    expect(response.send).not.toHaveBeenCalled()
  })
})
