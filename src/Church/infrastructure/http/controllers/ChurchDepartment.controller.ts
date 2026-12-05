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
  ChangeChurchDepartmentStatus,
  CreateChurchDepartment,
  GetChurchDepartment,
  ListChurchDepartments,
  UpdateChurchDepartment,
} from "@/Church/applications"
import {
  ChurchDepartmentMongoRepository,
  ChurchMongoRepository,
  MemberMongoRepository,
} from "@/Church/infrastructure"
import {
  type ChurchDepartment,
  type ChurchDepartmentDTO,
  type ChurchDepartmentListQuery,
  type ChurchDepartmentStatusBody,
  type ChangeChurchDepartmentStatusRequest,
  type CreateChurchDepartmentBody,
  type UpdateChurchDepartmentBody,
} from "@/Church/domain"
import {
  type AuthenticatedRequest,
  Can,
  PermissionMiddleware,
} from "@/Shared/infrastructure"
import { CreateChurchDepartmentValidator } from "../validators/CreateChurchDepartment.validator"
import { UpdateChurchDepartmentValidator } from "../validators/UpdateChurchDepartment.validator"
import { ListChurchDepartmentsValidator } from "../validators/ListChurchDepartments.validator"
import { ChangeChurchDepartmentStatusValidator } from "../validators/ChangeChurchDepartmentStatus.validator"
import { ensureChurchScope } from "../utils/churchScope"

const toDepartmentResponse = (
  department: ChurchDepartment
): ChurchDepartmentDTO => {
  const { nameKey: _nameKey, ...response } = department.toPrimitives()
  return response
}

const parseOptionalBoolean = (
  value: string | boolean | undefined
): boolean | undefined => {
  if (typeof value === "boolean") return value
  if (value === undefined || value === null || value === "") return undefined
  if (value === "true") return true
  if (value === "false") return false
  return undefined
}

@Controller("/api/v1/church/department")
export class ChurchDepartmentController {
  @Post("/")
  @Use([
    PermissionMiddleware,
    Can("church", "upsert"),
    CreateChurchDepartmentValidator,
  ])
  async create(
    @Body() body: CreateChurchDepartmentBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const department = await new CreateChurchDepartment(
        ChurchDepartmentMongoRepository.getInstance(),
        ChurchMongoRepository.getInstance(),
        MemberMongoRepository.getInstance()
      ).execute({
        ...body,
        churchId,
        currentUserId: req.auth.userId!,
      })

      res.status(HttpStatus.CREATED).send(toDepartmentResponse(department))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Get("/list")
  @Use([
    PermissionMiddleware,
    Can("church", ["search", "upsert"]),
    ListChurchDepartmentsValidator,
  ])
  async list(
    @Query() query: ChurchDepartmentListQuery,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const result = await new ListChurchDepartments(
        ChurchDepartmentMongoRepository.getInstance()
      ).execute({
        churchId,
        page: Number(query.page),
        perPage: Number(query.perPage),
        search: query.search,
        isActive: parseOptionalBoolean(query.isActive),
      })

      res.status(HttpStatus.OK).send({
        count: result.count,
        nextPag: result.nextPag,
        results: result.results.map((department) =>
          toDepartmentResponse(department)
        ),
      })
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Get("/:departmentId")
  @Use([PermissionMiddleware, Can("church", ["search", "upsert"])])
  async get(
    @Param("departmentId") departmentId: string,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const department = await new GetChurchDepartment(
        ChurchDepartmentMongoRepository.getInstance()
      ).execute({ churchId, departmentId })

      res.status(HttpStatus.OK).send(toDepartmentResponse(department))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Put("/:departmentId")
  @Use([
    PermissionMiddleware,
    Can("church", "upsert"),
    UpdateChurchDepartmentValidator,
  ])
  async update(
    @Param("departmentId") departmentId: string,
    @Body() body: UpdateChurchDepartmentBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const department = await new UpdateChurchDepartment(
        ChurchDepartmentMongoRepository.getInstance(),
        MemberMongoRepository.getInstance()
      ).execute({
        ...body,
        churchId,
        departmentId,
        currentUserId: req.auth.userId!,
      })

      res.status(HttpStatus.OK).send(toDepartmentResponse(department))
    } catch (error) {
      domainResponse(error, res)
    }
  }

  @Patch("/:departmentId/status")
  @Use([
    PermissionMiddleware,
    Can("church", "upsert"),
    ChangeChurchDepartmentStatusValidator,
  ])
  async changeStatus(
    @Param("departmentId") departmentId: string,
    @Body() body: ChurchDepartmentStatusBody,
    @Req() req: AuthenticatedRequest,
    @Res() res: ServerResponse
  ) {
    const churchId = ensureChurchScope(req, res)
    if (!churchId) return

    try {
      const request: ChangeChurchDepartmentStatusRequest = {
        churchId,
        departmentId,
        isActive: body.isActive,
        currentUserId: req.auth.userId!,
      }

      const department = await new ChangeChurchDepartmentStatus(
        ChurchDepartmentMongoRepository.getInstance()
      ).execute(request)

      res.status(HttpStatus.OK).send(toDepartmentResponse(department))
    } catch (error) {
      domainResponse(error, res)
    }
  }
}
