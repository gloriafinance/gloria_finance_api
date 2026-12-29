import type { BunMultipartFile } from "bun-platform-kit"
import { FinancialMonthValidator } from "@/ConsolidatedFinancial/applications"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import type { RecordPurchaseRequest } from "@/Purchases/domain/requests"
import { StorageProviderService } from "@/Shared/infrastructure"
import { mergePdfFilesService } from "./MergePdfFiles.service"

export type RecordPurchasePayload = Omit<
  RecordPurchaseRequest,
  "churchId" | "createdBy" | "invoice" | "sessionId"
>

/** Shared input preparation for the manual purchase and its MCP interaction. */
export async function preparePurchasePayload(
  body: RecordPurchasePayload,
  actor: { churchId: string; name: string },
  invoiceFiles: BunMultipartFile[]
): Promise<RecordPurchaseRequest> {
  const invoiceFile = await mergePdfFilesService(invoiceFiles)
  const request = {
    ...body,
    churchId: actor.churchId,
    createdBy: actor.name,
    invoice: "",
  }
  const date = new Date(request.purchaseDate)
  await new FinancialMonthValidator(
    FinancialYearMongoRepository.getInstance()
  ).validate({
    churchId: request.churchId,
    month: date.getUTCMonth() + 1,
    year: date.getFullYear(),
  })
  request.invoice =
    await StorageProviderService.getInstance().uploadFile(invoiceFile)
  return request
}
