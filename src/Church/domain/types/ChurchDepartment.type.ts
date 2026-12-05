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
