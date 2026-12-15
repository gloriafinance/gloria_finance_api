import { StorageProviderService } from "@/Shared/infrastructure"
import { Purchase } from "../../../domain"
import type { Paginate } from "@abejarano/ts-mongodb-criteria"

export default async (list: Paginate<Purchase>) => {
  const storage = StorageProviderService.getInstance()
  let results = []

  for (const item of list.results) {
    const object = item.toPrimitives()
    object.invoice = await storage.downloadFile(item.getInvoiceFile())
    results.push(object)
  }

  return {
    count: list.count,
    nextPag: list.nextPag,
    results,
  }
}
