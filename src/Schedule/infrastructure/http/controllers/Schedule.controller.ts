import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req,
  Res,
  type ServerResponse,
  Use,
} from "bun-platform-kit"
import { HttpStatus } from "@/Shared/domain"
import domainResponse from "@/Shared/helpers/domainResponse"
import {
  ChangeScheduleEventStatus,
  CreateScheduleEvent,
  GetScheduleEvent,
  ListScheduleEvents,
  UpdateScheduleEvent,
} from "@/Schedule/application"
import { ScheduleEventMongoRepository } from "@/Schedule/infrastructure"
import {
  ChurchDepartmentMongoRepository,
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import type {
  ChangeScheduleEventStatusBody,
  CreateScheduleEventBody,
  ListScheduleEventsQuery,
  ScheduleEvent,
  ScheduleEventDTO,
  UpdateScheduleEventBody,
} from "@/Schedule/domain"
import {
  type AuthenticatedRequest,
  Can,
  PermissionMiddleware,
} from "@/Shared/infrastructure"
import { CreateScheduleEventValidator } from "../validators/CreateScheduleEvent.validator"
import { UpdateScheduleEventValidator } from "../validators/UpdateScheduleEvent.validator"
import { ListScheduleEventsValidator } from "../validators/ListScheduleEvents.validator"
import { ChangeScheduleEventStatusValidator } from "../validators/ChangeScheduleEventStatus.validator"
import { ensureChurchScope } from "../utils/scheduleScope"

const toScheduleEventResponse = (event: ScheduleEvent): ScheduleEventDTO =>
  event.toPrimitives()

@Controller("/api/v1/schedule")
export class ScheduleController {
  @Post("/")
  @Use([
    PermissionMiddleware,
    Can("schedule", "configure"),
    CreateScheduleEventValidator,
  ])
  async create(
    @Body() body: CreateScheduleEventBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const event = await new CreateScheduleEvent(
        ScheduleEventMongoRepository.getInstance(),
        ChurchMongoRepository.getInstance(),
        MemberMongoRepository.getInstance(),
        ChurchDepartmentMongoRepository.getInstance()
      ).execute({
        ...body,
        churchId,
        currentUserId: req.auth.userId!,
      })

      res.status(HttpStatus.CREATED).send(toScheduleEventResponse(event))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Get("/")
  @Use([
    PermissionMiddleware,
    Can("schedule", ["configure", "read"]),
    ListScheduleEventsValidator,
  ])
  async list(
    @Query() query: ListScheduleEventsQuery,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const result = await new ListScheduleEvents(
        ScheduleEventMongoRepository.getInstance()
      ).execute({
        ...query,
        churchId,
        page: Number(query.page),
        perPage: Number(query.perPage),
      })

      res.status(HttpStatus.OK).send({
        count: result.count,
        nextPag: result.nextPag,
        results: result.results.map((event) => toScheduleEventResponse(event)),
      })
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Get("/:scheduleId")
  @Use([PermissionMiddleware, Can("schedule", ["configure", "read"])])
  async get(
    @Param("scheduleId") scheduleId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const event = await new GetScheduleEvent(
        ScheduleEventMongoRepository.getInstance()
      ).execute({ churchId, scheduleId })

      res.status(HttpStatus.OK).send(toScheduleEventResponse(event))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Put("/:scheduleId")
  @Use([
    PermissionMiddleware,
    Can("schedule", "configure"),
    UpdateScheduleEventValidator,
  ])
  async update(
    @Param("scheduleId") scheduleId: string,
    @Body() body: UpdateScheduleEventBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const event = await new UpdateScheduleEvent(
        ScheduleEventMongoRepository.getInstance(),
        MemberMongoRepository.getInstance(),
        ChurchDepartmentMongoRepository.getInstance()
      ).execute({
        ...body,
        churchId,
        scheduleId,
        currentUserId: req.auth.userId!,
      })

      res.status(HttpStatus.OK).send(toScheduleEventResponse(event))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Patch("/:scheduleId/status")
  @Use([
    PermissionMiddleware,
    Can("schedule", "configure"),
    ChangeScheduleEventStatusValidator,
  ])
  async changeStatus(
    @Param("scheduleId") scheduleId: string,
    @Body() body: ChangeScheduleEventStatusBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const event = await new ChangeScheduleEventStatus(
        ScheduleEventMongoRepository.getInstance()
      ).execute({
        churchId,
        scheduleId,
        status: body.status,
        currentUserId: req.auth.userId!,
      })

      res.status(HttpStatus.OK).send(toScheduleEventResponse(event))
    } catch (error) {
      domainResponse(error, res)
    }
  }
}
