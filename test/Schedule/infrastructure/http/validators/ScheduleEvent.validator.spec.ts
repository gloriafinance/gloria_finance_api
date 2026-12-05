import { CreateScheduleEventValidator } from "@/Schedule/infrastructure/http/validators/CreateScheduleEvent.validator"
import { ChangeScheduleEventStatusValidator } from "@/Schedule/infrastructure/http/validators/ChangeScheduleEventStatus.validator"

const buildResponse = () => {
  const res: any = {
    status: jest.fn(),
    send: jest.fn(),
  }
  res.status.mockReturnValue(res)
  return res
}

const validPayload = {
  type: "SUNDAY_SERVICE",
  title: "Culto de Adoración",
  startsAt: "2026-12-13T14:00:00.000Z",
  endsAt: "2026-12-13T16:00:00.000Z",
  timezone: "America/Sao_Paulo",
  location: { name: "Templo Principal" },
  director: { name: "Pr. Juan" },
  teams: [],
  visibility: "PUBLIC",
}

describe("Schedule event validators", () => {
  it("accepts a valid create payload", async () => {
    const res = buildResponse()
    const next = jest.fn()

    await CreateScheduleEventValidator({ body: validPayload } as any, res, next)

    expect(next).toHaveBeenCalledTimes(1)
    expect(res.status).not.toHaveBeenCalled()
  })

  it("rejects an invalid create payload", async () => {
    const res = buildResponse()
    const next = jest.fn()

    await CreateScheduleEventValidator(
      { body: { ...validPayload, title: "", type: "INVALID" } } as any,
      res,
      next
    )

    expect(res.status).toHaveBeenCalledWith(422)
    expect(res.send).toHaveBeenCalled()
    expect(next).not.toHaveBeenCalled()
  })

  it("accepts a non-empty valid team", async () => {
    const res = buildResponse()
    const next = jest.fn()

    await CreateScheduleEventValidator(
      {
        body: {
          ...validPayload,
          teams: [
            {
              departmentId: "dept-1",
              departmentName: "Alabanza",
              participants: [{ name: "Carlos", role: "Voz", confirmed: true }],
            },
          ],
        },
      } as any,
      res,
      next
    )

    expect(next).toHaveBeenCalledTimes(1)
  })

  it("rejects a team without participants", async () => {
    const res = buildResponse()
    const next = jest.fn()

    await CreateScheduleEventValidator(
      {
        body: {
          ...validPayload,
          teams: [{ departmentId: "dept-1", departmentName: "Alabanza" }],
        },
      } as any,
      res,
      next
    )

    expect(res.status).toHaveBeenCalledWith(422)
    expect(next).not.toHaveBeenCalled()
  })

  it("validates status transitions payloads", async () => {
    const validRes = buildResponse()
    const validNext = jest.fn()

    await ChangeScheduleEventStatusValidator(
      { body: { status: "PUBLISHED" } } as any,
      validRes,
      validNext
    )

    expect(validNext).toHaveBeenCalledTimes(1)

    const invalidRes = buildResponse()
    const invalidNext = jest.fn()

    await ChangeScheduleEventStatusValidator(
      { body: { status: "ACTIVE" } } as any,
      invalidRes,
      invalidNext
    )

    expect(invalidRes.status).toHaveBeenCalledWith(422)
    expect(invalidNext).not.toHaveBeenCalled()
  })
})
