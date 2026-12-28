import { type FilterFinanceRecordRequest } from "@/Financial/domain"
import {
  Criteria,
  Filters,
  type FilterInputValue,
  Operator,
  Order,
  OrderTypes,
} from "@abejarano/ts-mongodb-criteria"
import { GenericException } from "@/Shared/domain"

export const PrepareFinanceRecordCriteria = (
  request: FilterFinanceRecordRequest
) => {
  if (
    typeof request.churchId !== "string" ||
    !request.churchId ||
    request.churchId.trim() !== request.churchId
  ) {
    throw new GenericException("A church is required to list financial records")
  }
  if (
    !Number.isSafeInteger(request.page) ||
    request.page < 1 ||
    !Number.isSafeInteger(request.perPage) ||
    request.perPage < 1 ||
    !Number.isSafeInteger(request.page * request.perPage)
  ) {
    throw new GenericException("Invalid financial records pagination")
  }

  const filters: Map<string, FilterInputValue>[] = [
    new Map([
      ["field", "churchId"],
      ["operator", Operator.EQUAL],
      ["value", request.churchId],
    ]),
  ]

  if (request.conceptType) {
    filters.push(
      new Map([
        ["field", "type"],
        ["operator", Operator.EQUAL],
        ["value", request.conceptType],
      ])
    )
  }

  if (request.availabilityAccountId) {
    filters.push(
      new Map([
        ["field", "availabilityAccount.availabilityAccountId"],
        ["operator", Operator.EQUAL],
        ["value", request.availabilityAccountId],
      ])
    )
  }

  if (request.financialConceptId) {
    filters.push(
      new Map([
        ["field", "financialConcept.financialConceptId"],
        ["operator", Operator.EQUAL],
        ["value", request.financialConceptId],
      ])
    )
  }

  if (request.referenceType) {
    filters.push(
      new Map([
        ["field", "reference.type"],
        ["operator", Operator.EQUAL],
        ["value", request.referenceType],
      ])
    )
  }

  if (request.referenceEntityId) {
    filters.push(
      new Map([
        ["field", "reference.entityId"],
        ["operator", Operator.EQUAL],
        ["value", request.referenceEntityId],
      ])
    )
  }

  const startDate =
    request.startDate === undefined
      ? undefined
      : utcDayBoundary(request.startDate, false)
  const endDate =
    request.endDate === undefined
      ? undefined
      : utcDayBoundary(request.endDate, true)

  if (startDate && endDate) {
    if (startDate > endDate) {
      throw new GenericException("Invalid financial records date range")
    }
    filters.push(
      new Map<string, FilterInputValue>([
        ["field", "date"],
        ["operator", Operator.BETWEEN],
        ["value", { start: startDate, end: endDate }],
      ])
    )
  } else if (startDate) {
    filters.push(
      new Map<string, FilterInputValue>([
        ["field", "date"],
        ["operator", Operator.GTE],
        ["value", startDate],
      ])
    )
  } else if (endDate) {
    filters.push(
      new Map<string, FilterInputValue>([
        ["field", "date"],
        ["operator", Operator.LTE],
        ["value", endDate],
      ])
    )
  }

  return new Criteria(
    Filters.fromValues(filters),
    Order.fromValues("date", OrderTypes.DESC),
    request.perPage,
    request.page
  )
}

// REST sends calendar days (YYYY-MM-DD); financial records are stored by
// execution date in UTC. Validate the date instead of accepting Date rollover.
function utcDayBoundary(value: string, end: boolean): Date {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new GenericException("Financial records dates must be YYYY-MM-DD")
  }
  const date = new Date(`${value}T00:00:00.000Z`)
  if (
    Number.isNaN(date.getTime()) ||
    date.toISOString().slice(0, 10) !== value
  ) {
    throw new GenericException("Invalid financial records date")
  }
  if (end) date.setUTCHours(23, 59, 59, 999)
  return date
}
