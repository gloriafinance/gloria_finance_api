import { MCP_AGENDA_CREATE_POLICY } from "@/SecuritySystem/infrastructure/mcp/McpAgendaToolPolicy"
import { describe, expect, it, mock } from "bun:test"
import { Church } from "@/Church/domain/Church"
import { ChurchStatus } from "@/Church/domain/enums/ChurchStatus.enum"
import { User } from "@/SecuritySystem/domain/User"
import {
  McpGrant,
  McpGrantStatus,
  type McpGrantPrimitives,
} from "@/SecuritySystem/domain/McpGrant"
import { McpAuthorizationError } from "@/SecuritySystem/domain/exceptions/McpAuthorizationError"
import type { IMcpGrantRepository } from "@/SecuritySystem/domain/interfaces/McpGrantRepository.interface"
import { ResolveMcpIdentity } from "@/SecuritySystem/applications/mcp/ResolveMcpIdentity"
import { ProvisionMcpGrant } from "@/SecuritySystem/applications/mcp/ProvisionMcpGrant"
import { ActivateMcpGrant } from "@/SecuritySystem/applications/mcp/ActivateMcpGrant"
import { RevokeMcpGrant } from "@/SecuritySystem/applications/mcp/RevokeMcpGrant"
import { AuthorizeMcpTool } from "@/SecuritySystem/applications/mcp/AuthorizeMcpTool"
import { AuthorizationService } from "@/SecuritySystem/applications/rbac/AuthorizationService"
import { Permission } from "@/SecuritySystem/domain/Permission"
import { UserAssignment } from "@/SecuritySystem/domain/UserAssignment"
import type { IPermissionRepository } from "@/SecuritySystem/domain/interfaces/rbac"
import type { ICacheService } from "@/Shared/domain"
import {
  MCP_READ_SCOPES,
  MCP_READ_TOOL_POLICIES,
} from "@/SecuritySystem/infrastructure/mcp/McpReadToolPolicy"
import roles from "@/fixtures/rbacRoles.json"

const binding = {
  userId: "user-1",
  churchId: "church-1",
  clientId: "client-1",
}
const scope = "context:read"
const otherScope = "other:read"
const requirement = { scope, permissionsAnyOf: ["context:read"] as const }

class MemoryGrants implements IMcpGrantRepository {
  readonly records = new Map<string, McpGrantPrimitives>()

  async provision(grant: McpGrant): Promise<void> {
    const data = grant.toPrimitives()
    if (
      [...this.records.values()].some(
        (record) =>
          record.userId === data.userId &&
          record.churchId === data.churchId &&
          record.clientId === data.clientId &&
          record.status === data.status
      )
    ) {
      throw new McpAuthorizationError("MCP_GRANT_CONFLICT")
    }
    this.records.set(data.grantId, data)
  }

  async one(filter: { grantId: string }): Promise<McpGrant | null> {
    const record = this.records.get(filter.grantId)
    return record ? McpGrant.fromPrimitives(record) : null
  }

  async activate(grant: McpGrant): Promise<boolean> {
    const data = grant.toPrimitives()
    const previous = this.records.get(data.grantId)
    if (previous?.status !== McpGrantStatus.PENDING) return false
    for (const record of this.records.values()) {
      if (
        record.userId === data.userId &&
        record.churchId === data.churchId &&
        record.clientId === data.clientId &&
        record.status === McpGrantStatus.ACTIVE
      ) {
        const old = McpGrant.fromPrimitives(record)
        old.revoke()
        this.records.set(record.grantId, old.toPrimitives())
      }
    }
    this.records.set(data.grantId, data)
    return true
  }

  async revoke(grant: McpGrant): Promise<void> {
    const data = grant.toPrimitives()
    if (this.records.get(data.grantId)?.status !== McpGrantStatus.REVOKED) {
      this.records.set(data.grantId, data)
    }
  }
}

function fixture() {
  const grants = new MemoryGrants()
  let user: User | undefined = User.fromPrimitives({
    userId: binding.userId,
    churchId: binding.churchId,
    name: "Synthetic actor",
    isActive: true,
    isSuperUser: true,
  })
  let church: Church | undefined = Church.fromPrimitives({
    churchId: binding.churchId,
    status: ChurchStatus.ACTIVE,
  })
  const users = {
    one: mock(async (filter: object) =>
      user && "userId" in filter && user.getUserId() === filter.userId
        ? user
        : null
    ),
  }
  const churches = {
    one: mock(async (filter: object) =>
      church && "churchId" in filter && church.getChurchId() === filter.churchId
        ? church
        : null
    ),
  }
  const identity = new ResolveMcpIdentity(users, churches)
  const rbac = {
    resolveAuthorizationFresh: mock(async () => ({
      permissions: [requirement.permissionsAnyOf[0]],
      roles: ["role"],
    })),
  }
  const provision = new ProvisionMcpGrant(grants, identity)
  const activate = new ActivateMcpGrant(grants, identity)
  const revoke = new RevokeMcpGrant(grants)
  const authorize = new AuthorizeMcpTool(grants, identity, rbac)
  const create = () =>
    provision.execute({
      userId: binding.userId,
      clientId: binding.clientId,
      requestedScopes: [scope, otherScope],
    })
  const createActive = async () => {
    const pending = await create()
    return activate.execute({ ...pending, consentedScopes: [scope] })
  }
  return {
    grants,
    users,
    churches,
    identity,
    rbac,
    create,
    createActive,
    activate,
    revoke,
    authorize,
    setUser: (value: User | undefined) => {
      user = value
    },
    setChurch: (value: Church | undefined) => {
      church = value
    },
    getUser: () => user!,
    getChurch: () => church!,
  }
}

describe("MCP grant and trusted authorization", () => {
  it("uses a server-created opaque reference, keeps the binding and narrows consent once", async () => {
    const f = fixture()
    const pending = await f.create()
    expect(pending).toMatchObject({
      ...binding,
      status: McpGrantStatus.PENDING,
    })
    expect(pending.grantId).toMatch(/^[0-9a-f-]{36}$/)
    const scopes = [scope]
    const active = await f.activate.execute({
      ...pending,
      consentedScopes: scopes,
    })
    scopes.push(otherScope)
    expect(active).toMatchObject({
      ...binding,
      grantId: pending.grantId,
      status: McpGrantStatus.ACTIVE,
      scopes: [scope],
    })
    expect(await f.authorize.execute(active, requirement)).toEqual({
      userId: binding.userId,
      churchId: binding.churchId,
      grantId: active.grantId,
      clientId: active.clientId,
    })
    expect(f.users.one).toHaveBeenCalledWith({ userId: binding.userId })
    expect(f.churches.one).toHaveBeenCalledWith({ churchId: binding.churchId })
    expect(f.rbac.resolveAuthorizationFresh).toHaveBeenCalledWith(
      binding.churchId,
      binding.userId
    )
    await expect(
      f.activate.execute({ ...active, consentedScopes: [scope, otherScope] })
    ).rejects.toMatchObject({ name: "MCP_GRANT_INVALID_STATE" })
  })

  it("admits first-party confirmation from the exact persisted binding and current actor, without a token", async () => {
    const f = fixture()
    const active = await f.createActive()
    const reference = {
      userId: active.userId,
      churchId: active.churchId,
      clientId: active.clientId,
      grantId: active.grantId,
    }
    f.users.one.mockClear()
    const actor = await f.identity.execute(reference.userId)
    expect(actor.name).toBe("Synthetic actor")
    await expect(
      f.authorize.authorizeHuman(actor, reference, requirement)
    ).resolves.toBeUndefined()
    expect(f.users.one).toHaveBeenCalledTimes(1)
    await expect(
      f.authorize.authorizeHuman(actor, reference, {
        ...requirement,
        scope: otherScope,
      })
    ).rejects.toMatchObject({
      name: "MCP_SCOPE_NOT_GRANTED",
    })
    await f.revoke.execute(reference)
    await expect(
      f.authorize.authorizeHuman(actor, reference, requirement)
    ).rejects.toMatchObject({
      name: "MCP_INVALID_GRANT",
    })
  })

  it("rejects pending, unknown and revoked references; reconnection never revives the old ID", async () => {
    const f = fixture()
    const pending = await f.create()
    await expect(
      f.authorize.execute(pending, requirement)
    ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
    await expect(
      f.authorize.execute({ ...pending, grantId: "unknown" }, requirement)
    ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
    await expect(f.create()).rejects.toMatchObject({
      name: "MCP_GRANT_CONFLICT",
    })
    const old = await f.activate.execute({
      ...pending,
      consentedScopes: [scope],
    })
    await f.revoke.execute(old)
    await f.revoke.execute(old)
    const fresh = await f.createActive()
    expect(fresh.grantId).not.toBe(old.grantId)
    await expect(
      f.activate.execute({ ...old, consentedScopes: [scope] })
    ).rejects.toMatchObject({ name: "MCP_GRANT_INVALID_STATE" })
    await expect(f.authorize.execute(old, requirement)).rejects.toMatchObject({
      name: "MCP_INVALID_GRANT",
    })
    await f.revoke.execute(old)
    await expect(f.authorize.execute(fresh, requirement)).resolves.toEqual({
      userId: binding.userId,
      churchId: binding.churchId,
      grantId: fresh.grantId,
      clientId: fresh.clientId,
    })
  })

  it("keeps the active grant during pending reconsent and cancellation, replacing it only after consent", async () => {
    const f = fixture()
    const old = await f.createActive()
    const pending = await f.create()
    await expect(f.create()).rejects.toMatchObject({
      name: "MCP_GRANT_CONFLICT",
    })
    expect(await f.authorize.execute(old, requirement)).toMatchObject({
      grantId: old.grantId,
    })
    await expect(
      f.authorize.execute(pending, requirement)
    ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
    await f.revoke.execute(pending)
    expect(await f.authorize.execute(old, requirement)).toMatchObject({
      grantId: old.grantId,
    })
    const next = await f.create()
    const active = await f.activate.execute({
      ...next,
      consentedScopes: [scope],
    })
    expect(active.grantId).not.toBe(old.grantId)
    await expect(f.authorize.execute(old, requirement)).rejects.toMatchObject({
      name: "MCP_INVALID_GRANT",
    })
    await expect(
      f.authorize.execute(active, requirement)
    ).resolves.toMatchObject({ grantId: active.grantId })
  })

  it("revokes an abandoned pending generation without granting it", async () => {
    const f = fixture()
    const old = await f.create()
    await f.revoke.execute(old)
    const fresh = await f.create()
    expect(fresh.grantId).not.toBe(old.grantId)
    await expect(
      f.activate.execute({ ...old, consentedScopes: [scope] })
    ).rejects.toMatchObject({ name: "MCP_GRANT_INVALID_STATE" })
    expect(
      (await f.grants.one({ grantId: fresh.grantId }))?.toPrimitives().status
    ).toBe(McpGrantStatus.PENDING)
  })

  it("rejects scope escalation, empty/duplicate/invalid scopes and insufficient token scopes", async () => {
    const f = fixture()
    for (const scopes of [
      [],
      [""],
      [scope, scope],
      ["bad scope"],
      ["scope\n"],
    ]) {
      expect(() => McpGrant.create(binding, scopes)).toThrow()
    }
    const pending = await f.create()
    await expect(
      f.activate.execute({ ...pending, consentedScopes: ["not-requested"] })
    ).rejects.toMatchObject({ name: "MCP_SCOPE_NOT_GRANTED" })
    const active = await f.activate.execute({
      ...pending,
      consentedScopes: [scope],
    })
    for (const scopes of [
      [],
      [otherScope],
      [scope, otherScope],
      [scope, scope],
    ]) {
      await expect(
        f.authorize.execute({ ...active, scopes }, requirement)
      ).rejects.toMatchObject({ name: "MCP_SCOPE_NOT_GRANTED" })
    }
    await expect(
      f.authorize.execute(active, { ...requirement, scope: otherScope })
    ).rejects.toMatchObject({ name: "MCP_SCOPE_NOT_GRANTED" })
    expect(f.rbac.resolveAuthorizationFresh).not.toHaveBeenCalled()
  })

  it("rejects each mismatched binding during consent, authorization and disconnect", async () => {
    const f = fixture()
    const pending = await f.create()
    for (const mismatch of [
      { userId: "other" },
      { churchId: "other" },
      { clientId: "other" },
    ]) {
      await expect(
        f.activate.execute({
          ...pending,
          ...mismatch,
          consentedScopes: [scope],
        })
      ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
      await expect(
        f.revoke.execute({ ...pending, ...mismatch })
      ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
    }
    const active = await f.activate.execute({
      ...pending,
      consentedScopes: [scope],
    })
    for (const mismatch of [
      { userId: "other" },
      { churchId: "other" },
      { clientId: "other" },
    ]) {
      await expect(
        f.authorize.execute({ ...active, ...mismatch }, requirement)
      ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
    }
    expect(f.rbac.resolveAuthorizationFresh).not.toHaveBeenCalled()
  })

  it("resolves tenant from the user and rejects a current tenant change at consent and tool boundaries", async () => {
    const f = fixture()
    const pending = await f.create()
    f.setUser(
      User.fromPrimitives({
        userId: binding.userId,
        churchId: "church-2",
        isActive: true,
      })
    )
    f.setChurch(
      Church.fromPrimitives({
        churchId: "church-2",
        status: ChurchStatus.ACTIVE,
      })
    )
    await expect(
      f.activate.execute({ ...pending, consentedScopes: [scope] })
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    // Activate a different user's own fixture, then simulate tenant change.
    const g = fixture()
    const active = await g.createActive()
    g.setUser(
      User.fromPrimitives({
        userId: binding.userId,
        churchId: "church-2",
        isActive: true,
      })
    )
    g.setChurch(
      Church.fromPrimitives({
        churchId: "church-2",
        status: ChurchStatus.ACTIVE,
      })
    )
    await expect(
      g.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    expect(g.rbac.resolveAuthorizationFresh).not.toHaveBeenCalled()
    const newTenant = await g.create()
    expect(newTenant.churchId).toBe("church-2")
    expect(newTenant.grantId).not.toBe(active.grantId)
  })

  it("denies missing or disabled user and every non-active church status at every operation", async () => {
    const f = fixture()
    const active = await f.createActive()
    const originalUser = f.getUser()
    const originalChurch = f.getChurch()
    f.setUser(undefined)
    await expect(
      f.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    await expect(f.create()).rejects.toMatchObject({
      name: "MCP_IDENTITY_NOT_ALLOWED",
    })
    f.setUser(originalUser.disable())
    await expect(
      f.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    f.setUser(originalUser.enable())
    f.setChurch(undefined)
    await expect(
      f.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    f.setChurch(originalChurch)
    for (const status of [
      ChurchStatus.DISABLED,
      ChurchStatus.INACTIVE,
      ChurchStatus.NO_MINISTER,
    ]) {
      originalChurch.setStatus(status)
      await expect(
        f.authorize.execute(active, requirement)
      ).rejects.toMatchObject({ name: "MCP_IDENTITY_NOT_ALLOWED" })
    }
    expect(f.rbac.resolveAuthorizationFresh).not.toHaveBeenCalled()
  })

  it("never grants implicit superuser privileges; denies disconnect during RBAC lookup", async () => {
    const f = fixture()
    const active = await f.createActive()
    expect(f.getUser().isSuperUser).toBe(true)
    f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
      permissions: [],
      roles: [],
    })
    await expect(
      f.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_PERMISSION_DENIED" })
    f.rbac.resolveAuthorizationFresh.mockImplementationOnce(async () => {
      await f.revoke.execute(active)
      return { permissions: [requirement.permissionsAnyOf[0]], roles: ["role"] }
    })
    await expect(
      f.authorize.execute(active, requirement)
    ).rejects.toMatchObject({ name: "MCP_INVALID_GRANT" })
  })

  it("requires consented granular scopes AND exact OR permissions, using one fresh lookup per catalog", async () => {
    const f = fixture()
    const grant = McpGrant.create(binding, [...MCP_READ_SCOPES])
    await f.grants.provision(grant)
    const active = await f.activate.execute({
      ...grant.toPrimitives(),
      consentedScopes: [...MCP_READ_SCOPES],
    })
    const policies = Object.values(MCP_READ_TOOL_POLICIES)
    const expectedByRole: Record<string, string[]> = {
      ADMIN: ["allowed", "allowed", "allowed", "allowed", "allowed", "allowed"],
      PASTOR: [
        "allowed",
        "allowed",
        "allowed",
        "allowed",
        "allowed",
        "allowed",
      ],
      TREASURER: [
        "allowed",
        "allowed",
        "allowed",
        "allowed",
        "permission",
        "allowed",
      ],
      CONTADOR: [
        "allowed",
        "permission",
        "allowed",
        "allowed",
        "permission",
        "allowed",
      ],
      MEMBER: [
        "permission",
        "permission",
        "permission",
        "permission",
        "allowed",
        "permission",
      ],
    }
    const reads = mock(f.grants.one.bind(f.grants))
    f.grants.one = reads
    for (const role of roles) {
      f.rbac.resolveAuthorizationFresh.mockClear()
      reads.mockClear()
      f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
        permissions: role.permissions,
        roles: [role.roleId],
      })
      expect(await f.authorize.catalog(active, policies)).toEqual(
        expectedByRole[role.roleId]
      )
      expect(f.rbac.resolveAuthorizationFresh).toHaveBeenCalledTimes(1)
      expect(reads).toHaveBeenCalledTimes(2)
    }
    const incomplete = {
      ...active,
      scopes: [MCP_READ_TOOL_POLICIES.churchContext.scope],
    }
    f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
      permissions: ["church:search", "schedule:read"],
      roles: ["synthetic"],
    })
    expect(await f.authorize.catalog(incomplete, policies)).toEqual([
      "allowed",
      "scope",
      "scope",
      "scope",
      "scope",
      "scope",
    ])
    f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
      permissions: ["schedule:configure"],
      roles: ["synthetic"],
    })
    expect(
      await f.authorize.catalog(
        incomplete,
        [MCP_AGENDA_CREATE_POLICY],
        [MCP_AGENDA_CREATE_POLICY.scope]
      )
    ).toEqual(["step_up"])
    f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
      permissions: ["schedule:read"],
      roles: ["synthetic"],
    })
    expect(
      await f.authorize.catalog(
        incomplete,
        [MCP_AGENDA_CREATE_POLICY],
        [MCP_AGENDA_CREATE_POLICY.scope]
      )
    ).toEqual(["permission"])
    expect(
      await f.authorize.catalog(incomplete, [MCP_AGENDA_CREATE_POLICY])
    ).toEqual(["scope"])
    await expect(
      f.authorize.execute(incomplete, MCP_AGENDA_CREATE_POLICY)
    ).rejects.toMatchObject({ name: "MCP_SCOPE_NOT_GRANTED" })
    await expect(
      f.authorize.execute(incomplete, MCP_READ_TOOL_POLICIES.agenda)
    ).rejects.toMatchObject({ name: "MCP_SCOPE_NOT_GRANTED" })
    f.rbac.resolveAuthorizationFresh.mockResolvedValueOnce({
      permissions: ["schedule:*", "financial_configuration:*"],
      roles: ["synthetic"],
    })
    await expect(
      f.authorize.execute(active, MCP_READ_TOOL_POLICIES.agenda)
    ).rejects.toMatchObject({ name: "MCP_PERMISSION_DENIED" })
  })

  it("fresh RBAC uses the real calculation despite previous REST cache, without replacing it", async () => {
    const f = fixture()
    const active = await f.createActive()
    let permissionIds = ["context:read"]
    const assignment = UserAssignment.create(binding.churchId, binding.userId, [
      "role",
    ])
    const rolePermissionRepo = {
      findPermissionIdsByRoles: mock(async () => permissionIds),
      findPermissionIdsByRole: async () => [],
      replacePermissions: async () => {},
    }
    const permissionRepo = {
      findByIds: mock(async (ids: string[]) =>
        ids.map((id) =>
          Permission.create({
            permissionId: id,
            module: "context",
            action: "read",
            description: "",
            isSystem: true,
          })
        )
      ),
    } as unknown as IPermissionRepository
    const cacheStore = new Map<string, unknown>()
    const cache: ICacheService = {
      get: mock(async <T>(key: string) => (cacheStore.get(key) as T) ?? null),
      set: mock(async (key: string, value: unknown) => {
        cacheStore.set(key, value)
        return true
      }),
      invalidate: async (key) => {
        cacheStore.delete(key)
      },
      invalidateByPrefix: () => {},
    }
    const service = new AuthorizationService(
      {
        findByUser: async () => assignment,
        assignRoles: async () => assignment,
        findUserIdsByRole: async () => [],
        deleteByUser: async () => {},
      },
      rolePermissionRepo,
      permissionRepo,
      cache
    )
    const authorize = new AuthorizeMcpTool(f.grants, f.identity, service)
    expect(
      (await service.resolveAuthorization(binding.churchId, binding.userId))
        .permissions
    ).toEqual([requirement.permissionsAnyOf[0]])
    expect(cache.get).toHaveBeenCalledTimes(1)
    expect(cache.set).toHaveBeenCalledTimes(1)
    expect(await authorize.execute(active, requirement)).toEqual({
      userId: binding.userId,
      churchId: binding.churchId,
      grantId: active.grantId,
      clientId: active.clientId,
    })
    permissionIds = []
    await expect(authorize.execute(active, requirement)).rejects.toMatchObject({
      name: "MCP_PERMISSION_DENIED",
    })
    expect(rolePermissionRepo.findPermissionIdsByRoles).toHaveBeenCalledTimes(3)
    expect(cache.get).toHaveBeenCalledTimes(1)
    expect(cache.set).toHaveBeenCalledTimes(1)
    expect(
      (await service.resolveAuthorization(binding.churchId, binding.userId))
        .permissions
    ).toEqual([requirement.permissionsAnyOf[0]])
  })
})
