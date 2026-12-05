import { DateBR, StringToDate } from "@/Shared/helpers"
import { IdentifyEntity } from "@/Shared/adapter/IdentifyEntity.adapter"
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"
import { InvalidChurchDepartment } from "./exceptions/InvalidChurchDepartment.exception"
import type {
  ChurchDepartmentLeaderDTO,
  ChurchDepartmentPrimitives,
} from "./types/ChurchDepartment.type"

const NAME_MAX_LENGTH = 80
const DESCRIPTION_MAX_LENGTH = 500
const ROLE_MAX_LENGTH = 60
const MAX_LEADERS = 10

export class ChurchDepartment extends AggregateRoot {
  static collectionName(): string {
    return "church_departments"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private departmentId: string
  private churchId: string
  private name: string
  private nameKey: string
  private description?: string
  private isActive: boolean
  private leaders: ChurchDepartmentLeaderDTO[]
  private createdAt: Date
  private createdByUserId: string
  private updatedAt?: Date
  private updatedByUserId?: string

  static create(params: {
    churchId: string
    name: string
    description?: string
    isActive?: boolean
    leaders?: ChurchDepartmentLeaderDTO[]
    createdByUserId: string
    createdAt?: Date
  }): ChurchDepartment {
    const department = new ChurchDepartment()
    department.departmentId = IdentifyEntity.get("department")
    department.churchId = ChurchDepartment.requireString(
      params.churchId,
      "churchId"
    )
    department.name = ChurchDepartment.normalizeName(params.name)
    department.nameKey = ChurchDepartment.normalizeNameKey(department.name)
    department.description = ChurchDepartment.normalizeDescription(
      params.description
    )
    department.isActive = params.isActive ?? true
    department.leaders = ChurchDepartment.normalizeLeaders(params.leaders ?? [])
    department.createdAt = params.createdAt ?? DateBR()
    department.createdByUserId = ChurchDepartment.requireString(
      params.createdByUserId,
      "createdByUserId"
    )

    return department
  }

  static fromPrimitives(plainData: any): ChurchDepartment {
    const department = new ChurchDepartment()
    const departmentId = ChurchDepartment.requireString(
      plainData?.departmentId,
      "departmentId"
    )
    const churchId = ChurchDepartment.requireString(
      plainData?.churchId,
      "churchId"
    )
    const name = ChurchDepartment.normalizeName(plainData?.name)
    const nameKey = ChurchDepartment.requireString(
      plainData?.nameKey,
      "nameKey"
    )
    const expectedNameKey = ChurchDepartment.normalizeNameKey(name)

    if (nameKey !== expectedNameKey) {
      throw new InvalidChurchDepartment(
        "Persisted church department nameKey does not match its name"
      )
    }

    if (!Array.isArray(plainData?.leaders)) {
      throw new InvalidChurchDepartment(
        "Persisted church department is missing required field: leaders"
      )
    }

    department.departmentId = departmentId
    department.churchId = churchId
    department.name = name
    department.nameKey = nameKey
    department.description = ChurchDepartment.normalizeDescription(
      plainData?.description
    )
    department.isActive = ChurchDepartment.requireBoolean(
      plainData?.isActive,
      "isActive"
    )
    department.leaders = ChurchDepartment.normalizeLeaders(plainData.leaders)
    department.createdAt = ChurchDepartment.requireDate(
      plainData?.createdAt,
      "createdAt"
    )
    department.createdByUserId = ChurchDepartment.requireString(
      plainData?.createdByUserId,
      "createdByUserId"
    )
    department.updatedAt = ChurchDepartment.optionalDate(
      plainData?.updatedAt,
      "updatedAt"
    )
    department.updatedByUserId =
      plainData?.updatedByUserId === undefined
        ? undefined
        : String(plainData.updatedByUserId)

    return department
  }

  updateDetails(params: {
    name: string
    description?: string
    isActive?: boolean
    leaders?: ChurchDepartmentLeaderDTO[]
    updatedByUserId?: string
  }): void {
    this.name = ChurchDepartment.normalizeName(params.name)
    this.nameKey = ChurchDepartment.normalizeNameKey(this.name)
    this.description = ChurchDepartment.normalizeDescription(params.description)

    if (typeof params.isActive === "boolean") {
      this.isActive = params.isActive
    }

    if (params.leaders !== undefined) {
      this.leaders = ChurchDepartment.normalizeLeaders(params.leaders)
    }

    this.touch(params.updatedByUserId)
  }

  changeStatus(isActive: boolean, updatedByUserId?: string): void {
    this.isActive = isActive
    this.touch(updatedByUserId)
  }

  getDepartmentId(): string {
    return this.departmentId
  }

  getChurchId(): string {
    return this.churchId
  }

  getName(): string {
    return this.name
  }

  getNameKey(): string {
    return this.nameKey
  }

  getDescription(): string | undefined {
    return this.description
  }

  getIsActive(): boolean {
    return this.isActive
  }

  getLeaders(): ChurchDepartmentLeaderDTO[] {
    return this.leaders
  }

  getCreatedAt(): Date {
    return this.createdAt
  }

  getCreatedByUserId(): string {
    return this.createdByUserId
  }

  getUpdatedAt(): Date | undefined {
    return this.updatedAt
  }

  getUpdatedByUserId(): string | undefined {
    return this.updatedByUserId
  }

  private static requireString(value: unknown, field: string): string {
    const normalized = String(value ?? "").trim()
    if (!normalized) {
      throw new InvalidChurchDepartment(
        `Church department field "${field}" is required`
      )
    }
    return normalized
  }

  private static requireBoolean(value: unknown, field: string): boolean {
    if (typeof value !== "boolean") {
      throw new InvalidChurchDepartment(
        `Church department field "${field}" must be a boolean`
      )
    }
    return value
  }

  private static requireDate(value: unknown, field: string): Date {
    const date =
      value instanceof Date
        ? value
        : value
          ? StringToDate(String(value))
          : undefined

    if (!date || Number.isNaN(date.getTime())) {
      throw new InvalidChurchDepartment(
        `Church department field "${field}" must be a valid date`
      )
    }

    return date
  }

  private static optionalDate(value: unknown, field: string): Date | undefined {
    if (value === undefined || value === null) return undefined
    return ChurchDepartment.requireDate(value, field)
  }

  static normalizeName(name: string): string {
    const normalized = String(name ?? "").trim()
    if (!normalized) {
      throw new InvalidChurchDepartment("Department name is required")
    }
    if (normalized.length > NAME_MAX_LENGTH) {
      throw new InvalidChurchDepartment(
        `Department name must not exceed ${NAME_MAX_LENGTH} characters`
      )
    }
    return normalized
  }

  static normalizeNameKey(name: string): string {
    return String(name ?? "")
      .trim()
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, " ")
  }

  private static normalizeDescription(
    description?: string
  ): string | undefined {
    const normalized = String(description ?? "").trim()
    if (!normalized) return undefined
    if (normalized.length > DESCRIPTION_MAX_LENGTH) {
      throw new InvalidChurchDepartment(
        `Department description must not exceed ${DESCRIPTION_MAX_LENGTH} characters`
      )
    }
    return normalized
  }

  private static normalizeLeaders(
    leaders: ChurchDepartmentLeaderDTO[]
  ): ChurchDepartmentLeaderDTO[] {
    if (!Array.isArray(leaders)) {
      throw new InvalidChurchDepartment("Department leaders must be an array")
    }
    if (leaders.length > MAX_LEADERS) {
      throw new InvalidChurchDepartment(
        `A department can have at most ${MAX_LEADERS} leaders`
      )
    }

    const seenMemberIds = new Set<string>()

    return leaders.map((leader) => {
      const memberId = String(leader.memberId ?? "").trim()
      const name = String(leader.name ?? "").trim()
      const role = String(leader.role ?? "").trim()

      if (!memberId) {
        throw new InvalidChurchDepartment("Leader memberId is required")
      }
      if (!name) {
        throw new InvalidChurchDepartment("Leader name is required")
      }
      if (!role) {
        throw new InvalidChurchDepartment("Leader role is required")
      }
      if (role.length > ROLE_MAX_LENGTH) {
        throw new InvalidChurchDepartment(
          `Leader role must not exceed ${ROLE_MAX_LENGTH} characters`
        )
      }
      if (seenMemberIds.has(memberId)) {
        throw new InvalidChurchDepartment(
          "The same member cannot be assigned as leader more than once"
        )
      }

      seenMemberIds.add(memberId)
      return { memberId, name, role }
    })
  }

  toPrimitives(): ChurchDepartmentPrimitives {
    return {
      departmentId: this.departmentId,
      churchId: this.churchId,
      name: this.name,
      nameKey: this.nameKey,
      description: this.description,
      isActive: this.isActive,
      leaders: this.leaders,
      createdAt: this.createdAt,
      createdByUserId: this.createdByUserId,
      updatedAt: this.updatedAt,
      updatedByUserId: this.updatedByUserId,
    }
  }

  private touch(updatedByUserId?: string): void {
    if (updatedByUserId) {
      this.updatedByUserId = updatedByUserId
    }
    this.updatedAt = DateBR()
  }
}
