import type { IPurchaseRepository } from "../domain/interfaces"
import type { FilterPurchasesRequest } from "../domain/requests"
import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
  type Paginate,
} from "@abejarano/ts-mongodb-criteria"
import { Purchase } from "../domain"

export class SearchPurchase {
  constructor(private readonly purchaseRepository: IPurchaseRepository) {}

  async execute(request: FilterPurchasesRequest): Promise<Paginate<Purchase>> {
    return await this.purchaseRepository.list(this.prepareCriteria(request))
  }

  private prepareCriteria(request: FilterPurchasesRequest) {
    const filters = []

    if (request.churchId) {
      filters.push(
        new Map([
          ["field", "churchId"],
          ["operator", Operator.EQUAL],
          ["value", request.churchId],
        ])
      )
    }

    if (request.startDate) {
      filters.push(
        new Map<string, string | Date>([
          ["field", "purchaseDate"],
          ["operator", Operator.GTE],
          ["value", new Date(request.startDate)],
        ])
      )
    }

    if (request.endDate) {
      filters.push(
        new Map<string, string | Date>([
          ["field", "purchaseDate"],
          ["operator", Operator.LTE],
          ["value", new Date(request.endDate)],
        ])
      )
    }

    return new Criteria(
      Filters.fromValues(filters),
      Order.fromValues("purchaseDate", OrderTypes.DESC),
      Number(request.perPage),
      Number(request.page)
    )
  }
}
