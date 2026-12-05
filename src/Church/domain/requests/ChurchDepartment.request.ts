import type { ChurchDepartmentLeaderInput } from "../types/ChurchDepartment.type"

export type CreateChurchDepartmentRequest = {
  churchId: string
  name: string
  description?: string
  isActive?: boolean
  leaders?: ChurchDepartmentLeaderInput[]
  currentUserId: string
}

export type CreateChurchDepartmentBody = {
  name: string
  description?: string
  isActive?: boolean
  leaders?: ChurchDepartmentLeaderInput[]
}

export type UpdateChurchDepartmentBody = CreateChurchDepartmentBody

export type UpdateChurchDepartmentRequest = {
  churchId: string
  departmentId: string
  name: string
  description?: string
  isActive?: boolean
  leaders?: ChurchDepartmentLeaderInput[]
  currentUserId: string
}

export type ListChurchDepartmentsRequest = {
  churchId: string
  page: number
  perPage: number
  search?: string
  isActive?: boolean
}

export type ChangeChurchDepartmentStatusRequest = {
  churchId: string
  departmentId: string
  isActive: boolean
  currentUserId: string
}

export type ChurchDepartmentListQuery = {
  page: number
  perPage: number
  search?: string
  isActive?: string
}

export type ChurchDepartmentStatusBody = {
  isActive: boolean
}
