export type ChurchDepartmentLeaderDTO = {
  memberId: string
  name: string
  role: string
}

export type ChurchDepartmentLeaderInput = {
  memberId: string
  role: string
}

export type ChurchDepartmentDTO = {
  departmentId: string
  churchId: string
  name: string
  description?: string
  isActive: boolean
  leaders: ChurchDepartmentLeaderDTO[]
  createdAt: Date
  createdByUserId: string
  updatedAt?: Date
  updatedByUserId?: string
}

/**
 * Persistence representation. It includes internal indexed fields such as
 * nameKey that must never be exposed through the HTTP response DTO.
 */
export type ChurchDepartmentPrimitives = ChurchDepartmentDTO & {
  nameKey: string
}
