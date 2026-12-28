import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  Req,
  Res,
  type ServerResponse,
  Use,
} from "bun-platform-kit"
import type { AuthenticatedRequest } from "@/Shared/infrastructure"
import {
  Can,
  PermissionMiddleware,
  QueueService,
} from "@/Shared/infrastructure"
import CreateAccountReceivableValidator from "@/AccountsReceivable/infrastructure/http/validators/CreateAccountReceivable.validator"
import { FindChurchById } from "@/Church/applications"
import {
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import {
  CreateAccountReceivable,
  DashboardDataAccountReceive,
  ListAccountReceivable,
  PayAccountReceivable,
} from "@/AccountsReceivable/applications"
import { AccountsReceivableMongoRepository } from "@/AccountsReceivable/infrastructure/persistence/AccountsReceivableMongoRepository"
import {
  AvailabilityAccountMongoRepository,
  FinancialConceptMongoRepository,
} from "@/FinanceConfig/infrastructure/presistence"
import { FinanceRecordMongoRepository } from "@/Financial/infrastructure/persistence"
import {
  AccountReceivable,
  type AccountReceivableRequest,
  AccountReceivableType,
  type FilterAccountReceivableRequest,
  type PayAccountReceivableRequest,
} from "@/AccountsReceivable/domain"
import { NotifyPaymentCommitment } from "@/PushNotifications/applications"
import { AmountValue, HttpStatus } from "@/Shared/domain"
import domainResponse from "@/Shared/helpers/domainResponse"
import { Logger } from "@/Shared/adapter"
import type { Paginate } from "@abejarano/ts-mongodb-criteria"
import PayAccountReceivableValidator from "@/AccountsReceivable/infrastructure/http/validators/PayAccountReceivable.validator"
import { createCreateFinancialRecord } from "@/Financial/infrastructure/factories/FinancialRecordUseCaseFactory"
import { DateBR } from "@/Shared/helpers"
import { Cache } from "@/Shared/decorators"

@Controller("/api/v1/account-receivable")
export class AccountReceivableController {
  @Post("/")
  @Use([
    PermissionMiddleware,
    Can("accounts_receivable", "manage"),
    CreateAccountReceivableValidator,
  ])
  async create(
    @Body() body: AccountReceivableRequest,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      const church = await new FindChurchById(
        ChurchMongoRepository.getInstance()
      ).execute(req.auth.churchId)

      const account = await new CreateAccountReceivable(
        AccountsReceivableMongoRepository.getInstance(),
        FinancialConceptMongoRepository.getInstance(),
        AvailabilityAccountMongoRepository.getInstance(),
        createCreateFinancialRecord()
      ).execute(
        {
          church,
          churchId: req.auth.churchId,
          debtor: body.debtor,
          description: body.description,
          installments: body.installments,
          type: body.type,
          financialConceptId: body.financialConceptId,
          availabilityAccountId: body.availabilityAccountId,
          createdBy: req.auth.name,
          symbol: req.auth.symbolFormatMoney,
        },
        req.auth.userId!
      )

      // The receivable and, for LOAN, ledger effects are committed before
      // dispatching an external notification.
      if (
        body.type === AccountReceivableType.CONTRIBUTION ||
        body.type === AccountReceivableType.LOAN
      ) {
        await new NotifyPaymentCommitment(
          MemberMongoRepository.getInstance(),
          QueueService.getInstance()
        ).execute({
          account,
        })
      }

      res
        .status(HttpStatus.CREATED)
        .json({ message: "Account receivable created successfully" })
    } catch (e) {
      domainResponse(e, res)
    }
  }

  @Get("/")
  @Use([PermissionMiddleware, Can("accounts_receivable", "read")])
  async list(
    @Query() query: FilterAccountReceivableRequest,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      const logger = Logger("ListAccountReceivableController")

      const list: Paginate<AccountReceivable> = await new ListAccountReceivable(
        AccountsReceivableMongoRepository.getInstance()
      ).execute({
        ...query,
        churchId: req.auth.churchId,
      })

      logger.info(`Response list account receivable ${list.results.length}`)

      res.status(HttpStatus.OK).send(list)
    } catch (e) {
      domainResponse(e, res)
    }
  }

  @Post("/pay")
  @Use([
    PermissionMiddleware,
    Can("accounts_receivable", "apply_payments"),
    PayAccountReceivableValidator,
  ])
  async pay(
    @Body() body: Omit<PayAccountReceivableRequest, "date">,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      const installmentId = body.installmentId
      let installmentIds: string[] = []

      if (installmentId.includes(",")) {
        installmentIds = installmentId.split(",")
      } else {
        installmentIds = [installmentId]
      }

      await new PayAccountReceivable(
        FinancialConceptMongoRepository.getInstance(),
        AvailabilityAccountMongoRepository.getInstance(),
        AccountsReceivableMongoRepository.getInstance(),
        FinanceRecordMongoRepository.getInstance(),
        createCreateFinancialRecord()
      ).execute({
        ...body,
        churchId: req.auth.churchId,
        createdBy: req.auth.name,
        installmentIds,
        amount: AmountValue.create(Number(body.amount)),
        date: DateBR(),
        file: req?.files?.file,
      })

      res
        .status(HttpStatus.OK)
        .json({ message: "Account receivable paid successfully" })
    } catch (e) {
      domainResponse(e, res)
    }
  }

  @Cache("dashboard-account-receivable", 600)
  @Get("/dashboard-data")
  @Use([PermissionMiddleware])
  async dashboardAccountReceivable(
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    try {
      res
        .status(HttpStatus.OK)
        .send(
          await new DashboardDataAccountReceive(
            AccountsReceivableMongoRepository.getInstance()
          ).execute(req.auth.churchId)
        )
    } catch (e) {
      domainResponse(e, res)
    }
  }
}
