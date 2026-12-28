import { GenericException, HttpStatus } from "@/Shared/domain"
import domainResponse from "@/Shared/helpers/domainResponse"
import type {
  FilterFinanceRecordRequest,
  FinanceRecordReportFormat,
  FinanceRecordReportRequest,
  FinancialRecordCreateQueue,
  FinancialRecordRequest,
  InternalTransferRequest,
} from "../../../domain"
import {
  AccountType,
  ConceptType,
  CostCenter,
  FinancialConcept,
  FinancialRecordSource,
  FinancialRecordStatus,
} from "../../../domain"
import {
  CancelFinancialRecord,
  CreateInternalTransfer,
  FetchingFinanceRecord,
  FindOneFinanceRecord,
  GenerateFinanceRecordReport,
  ReverseInternalTransfer,
} from "@/Financial/applications"
import type { AuthenticatedRequest } from "@/Shared/infrastructure"
import {
  Can,
  NoOpStorage,
  PermissionMiddleware,
  QueueService,
  StorageProviderService,
} from "@/Shared/infrastructure"
import { FinancialYearMongoRepository } from "@/ConsolidatedFinancial/infrastructure"
import {
  AvailabilityAccountMongoRepository,
  FinanceRecordMongoRepository,
  OnlineContributionsMongoRepository,
} from "../../persistence"
import { CreateFinancialRecordJob } from "@/Financial/applications/jobs/CreateFinancialRecord.job"
import {
  createApplyFinancialRecordEffects,
  createCreateFinancialRecord,
} from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { toFinancialRecordType } from "@/Financial/domain/mappers"
import {
  FindCostCenterByCostCenterId,
  FindFinancialConceptByChurchIdAndFinancialConceptId,
  SearchAvailabilityAccount,
} from "@/FinanceConfig/applications"
import {
  FinancialConceptMongoRepository,
  FinancialConfigurationMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import type { ServerResponse } from "bun-platform-kit"
import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  Use,
} from "bun-platform-kit"
import FinancialRecordValidator from "@/Financial/infrastructure/http/validators/FinancialRecord.validator"
import InternalTransferValidator from "@/Financial/infrastructure/http/validators/InternalTransfer.validator"
import {
  FinanceRecordDTO,
  FinanceRecordPaginateDTO,
} from "@/Financial/infrastructure/http/dto/FinanceRecordPaginate.dto"
import { ChurchMongoRepository } from "@/Church/infrastructure"
import {
  HandlebarsHTMLAdapter,
  Logger,
  PuppeteerAdapter,
  XLSExportAdapter,
} from "@/Shared/adapter"
import { promises as fs } from "node:fs"

type FinanceRecordListQuery = Omit<
  FilterFinanceRecordRequest,
  "churchId" | "page" | "perPage"
> & { page: string; perPage: string }

type FinanceRecordExportQuery = Omit<
  FinanceRecordListQuery,
  "page" | "perPage"
> & {
  page?: string
  perPage?: string
  format?: FinanceRecordReportFormat
}

const parsePageNumber = (value: string): number => {
  if (typeof value !== "string" || !/^[1-9]\d*$/.test(value)) {
    throw new GenericException("Invalid financial records pagination")
  }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) {
    throw new GenericException("Invalid financial records pagination")
  }
  return parsed
}

const DEFAULT_PAGE = 1
const DEFAULT_PER_PAGE = 1000

const sanitizeFormat = (
  format?: string
): FinanceRecordReportFormat | undefined => {
  if (!format) {
    return undefined
  }

  const normalized = format.toLowerCase()

  if (normalized === "pdf") {
    return "pdf"
  }

  return "csv"
}

@Controller("/api/v1/finance/financial-record")
export class FinancialRecordController {
  private logger = Logger(FinancialRecordController.name)

  @Post("/")
  @Use([
    PermissionMiddleware,
    Can("financial_records", "create"),
    FinancialRecordValidator,
  ])
  async financialRecordController(
    @Body() body: FinancialRecordRequest & { createdBy: string },
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const request = {
      ...body,
      churchId: req.auth.churchId,
    }
    let confirmed = false
    let uploadedVoucher: string | undefined

    try {
      const financialConcept =
        await new FindFinancialConceptByChurchIdAndFinancialConceptId(
          FinancialConceptMongoRepository.getInstance()
        ).execute(request.churchId, request.financialConceptId)

      const availabilityAccount = await this.searchAvailabilityAccount(
        request,
        financialConcept
      )

      let costCenter: CostCenter | undefined

      if (
        financialConcept.getType() === ConceptType.OUTGO &&
        !request.costCenterId
      ) {
        //TODO message em portugues, should be internationalized
        res.status(HttpStatus.BAD_REQUEST).send({
          costCenterId: {
            message: "Deve selecionar um centro de custos.",
            rule: "required",
          },
        })
        return
      }
      if (
        financialConcept.getType() === ConceptType.OUTGO &&
        request.costCenterId
      ) {
        costCenter = await new FindCostCenterByCostCenterId(
          FinancialConfigurationMongoRepository.getInstance()
        ).execute(request.churchId, request.costCenterId)
      }

      if (req?.files?.file) {
        uploadedVoucher = await StorageProviderService.getInstance().uploadFile(
          req?.files?.file
        )
        request.voucher = uploadedVoucher
      }

      await new CreateFinancialRecordJob(createCreateFinancialRecord()).handle({
        ...request,
        costCenter,
        financialConcept,
        financialRecordType: toFinancialRecordType(financialConcept.getType()),
        availabilityAccount,
        status: FinancialRecordStatus.CLEARED,
        source: FinancialRecordSource.MANUAL,
      } as FinancialRecordCreateQueue)
      confirmed = true

      res.status(HttpStatus.CREATED).send({
        message: "successful financial record registration",
      })
    } catch (e) {
      if (!confirmed && uploadedVoucher) {
        await StorageProviderService.getInstance()
          .deleteFile(uploadedVoucher)
          .catch(() => undefined)
      }

      return domainResponse(e, res)
    }
  }

  @Post("/transfer-between-accounts")
  @Use([
    PermissionMiddleware,
    Can("financial_records", "transfer_between_accounts"),
    InternalTransferValidator,
  ])
  async transferBetweenAccounts(
    @Body() body: Omit<InternalTransferRequest, "churchId" | "createdBy">,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      const transfer = await new CreateInternalTransfer(
        FinancialYearMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        AvailabilityAccountMongoRepository.getInstance(),
        FinancialConceptMongoRepository.getInstance(),
        createApplyFinancialRecordEffects()
      ).execute({
        ...body,
        churchId: req.auth.churchId,
        createdBy: req.auth.name,
      })

      return res.status(HttpStatus.CREATED).send({
        message: "successful internal transfer registration",
        transfer,
      })
    } catch (e) {
      return domainResponse(e, res)
    }
  }

  @Patch("/cancel/:financialRecordId")
  @Use([PermissionMiddleware, Can("financial_records", "cancel")])
  async CancelFinancialRecordController(
    @Param("financialRecordId") financialRecordId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      await new CancelFinancialRecord(
        FinancialYearMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        AvailabilityAccountMongoRepository.getInstance(),
        QueueService.getInstance(),
        OnlineContributionsMongoRepository.getInstance(),
        createApplyFinancialRecordEffects()
      ).execute({
        financialRecordId: financialRecordId,
        churchId: req.auth.churchId,
        createdBy: req.auth.name,
      })

      res.status(HttpStatus.OK).send({
        message: "successful financial record cancellation",
      })
    } catch (e) {
      domainResponse(e, res)
    }
  }

  @Patch("/reverse-transfer/:transferId")
  @Use([PermissionMiddleware, Can("financial_records", "reverse_transfer")])
  async reverseTransferController(
    @Param("transferId") transferId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      await new ReverseInternalTransfer(
        FinancialYearMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        AvailabilityAccountMongoRepository.getInstance(),
        QueueService.getInstance(),
        OnlineContributionsMongoRepository.getInstance(),
        createApplyFinancialRecordEffects()
      ).execute({
        transferId,
        churchId: req.auth.churchId,
        createdBy: req.auth.name,
      })

      res.status(HttpStatus.OK).send({
        message: "successful internal transfer reversal",
      })
    } catch (e) {
      return domainResponse(e, res)
    }
  }

  @Get("/export")
  @Use([PermissionMiddleware, Can("financial_records", "reports")])
  async export(
    @Query() params: FinanceRecordExportQuery,
    @Res() res: ServerResponse,
    @Req() req: AuthenticatedRequest
  ) {
    try {
      const normalizedRequest: Omit<FinanceRecordReportRequest, "lang"> = {
        ...params,
        churchId: req.auth.churchId,
        format: sanitizeFormat(params.format),
        page:
          params.page === undefined
            ? DEFAULT_PAGE
            : parsePageNumber(params.page),
        perPage:
          params.perPage === undefined
            ? DEFAULT_PER_PAGE
            : parsePageNumber(params.perPage),
      }

      this.logger.info("Processando solicitação de relatório financeiro", {
        ...normalizedRequest,
        format: normalizedRequest.format ?? "csv",
      })

      const file = await new GenerateFinanceRecordReport(
        ChurchMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        new PuppeteerAdapter(
          new HandlebarsHTMLAdapter(),
          NoOpStorage.getInstance()
        ),
        new XLSExportAdapter()
      ).execute({ ...normalizedRequest, lang: req.auth.lang })

      const { path, filename } = file

      res.download!(path, filename, (error) => {
        fs.unlink(path).catch(() => undefined)

        //if (error && !res.headersSent) {
        if (error) {
          console.log(error)
          domainResponse(error, res)
        }
      })

      this.logger.info("Relatório financeiro gerado com sucesso")
    } catch (error: any) {
      this.logger.error("Erro ao gerar relatório financeiro", error)
      domainResponse(error, res)
    }
  }

  @Get("/")
  @Use([PermissionMiddleware, Can("financial_records", "read")])
  async fetching(
    @Query() q: FinanceRecordListQuery,
    @Res() res: ServerResponse,
    @Req() req: AuthenticatedRequest
  ) {
    try {
      const filter: FilterFinanceRecordRequest = {
        ...q,
        churchId: req.auth.churchId,
        page: parsePageNumber(q.page),
        perPage: parsePageNumber(q.perPage),
      }
      this.logger.info(
        `Filtering financial records with: ${JSON.stringify(filter)}`
      )
      const list = await new FetchingFinanceRecord(
        FinanceRecordMongoRepository.getInstance()
      ).execute(filter)

      res.status(HttpStatus.OK).send(await FinanceRecordPaginateDTO(list))
    } catch (e) {
      return domainResponse(e, res)
    }
  }

  @Get("/:financialRecordId")
  @Use([PermissionMiddleware, Can("financial_records", "read")])
  async one(
    @Param("financialRecordId") financialRecordId: string,
    @Res() res: ServerResponse
  ) {
    try {
      const financialRecord = await new FindOneFinanceRecord(
        FinanceRecordMongoRepository.getInstance()
      ).execute(financialRecordId)

      return res
        .status(HttpStatus.OK)
        .send(
          await FinanceRecordDTO(
            financialRecord.toPrimitives(),
            StorageProviderService.getInstance()
          )
        )
    } catch (e) {
      return domainResponse(e, res)
    }
  }

  private async searchAvailabilityAccount(
    request: FinancialRecordRequest,
    financialConcept: FinancialConcept
  ) {
    const account = await new SearchAvailabilityAccount(
      AvailabilityAccountMongoRepository.getInstance()
    ).execute({ availabilityAccountId: request.availabilityAccountId })

    if (account.getType() === AccountType.INVESTMENT) {
      throw new GenericException(
        `Selected availability account does not allow this ${financialConcept.getName()}`
      )
    }

    return account
  }
}
