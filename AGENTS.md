# Engineering Guidelines

## Design and engineering skills for agents

Before implementing or reviewing code, verify local skills with `bash scripts/install-agent-skills.sh --check`. In a new checkout, if missing, run `bash scripts/install-agent-skills.sh` to install the pinned official skills for Codex and Claude Code. If the environment blocks installation, report it and use available skills; do not claim they ran.

- **Ponytail** (`.agents/skills/ponytail/SKILL.md`): mandatory for coding and review. Reuse existing patterns, avoid unnecessary abstractions/dependencies, and make the smallest complete change with risk-proportionate tests.
- **Frontend Design** (`.agents/skills/frontend-design/SKILL.md`) and **Hallmark** (`.agents/skills/hallmark/SKILL.md`): mandatory for design, UX/UI, components and visual reviews. Use Hallmark for new UI or requested audit/redesign; use only relevant criteria for small existing UI maintenance. Do not redesign existing UI without an explicit request. Verify actual mobile/desktop or relevant native sizes.
- Repository rules, architecture, approved brand/tokens and flows prevail. Never omit security, accessibility, validation, tests or requested requirements to reduce code. Do not run optional hooks, external image generation or external asset downloads without specific authorization; do not add paid APIs/services, private-data transmission or production dependencies to use these skills.

These are development tools; generated local files are ignored in Git. They do not run during build or deployment.


This repository implements a **pure Domain-Driven Design (DDD)** service-oriented architecture for the Church Financial API using **TypeScript with Bun Platform Kit** (no NestJS or other heavy frameworks). The application uses **Bun Platform Kit** for HTTP routing and **MongoDB** with the custom `@abejarano/ts-mongodb-criteria` library for data persistence.

Follow the conventions below when extending or modifying the codebase.

---

## Change Policy (Mandatory)

-   `No backward-compat shims`: está prohibido agregar compatibilidad temporal (alias de endpoints, campos duplicados, fallbacks silenciosos, feature flags de transición) salvo petición explícita del usuario en ese ticket.
-   `Fix at source`: corregir siempre en la fuente de verdad (contrato/API/modelo) y actualizar todos los consumidores en el mismo cambio.
-   `Schema changes`: si hay cambio estructural de datos, hacer migration/backfill formal (idempotente) y retirar la estructura anterior; no mantener ambas.
-   `No hidden transitions`: si una transición es inevitable, debe estar aprobada explícitamente, con fecha de retiro y tareas de limpieza definidas.
-   `Strict contracts only`: backend, frontend y jobs deben intercambiar exactamente el formato pactado. Está prohibido agregar normalizaciones silenciosas, coerciones, reparaciones automáticas o tolerancia de payloads mal formados entre capas.

---

## Technology Stack

### Core Dependencies

-   **Runtime**: Bun with TypeScript
-   **Web Framework**: `bun-platform-kit`
-   **Database**: MongoDB (native driver v6.13.0)
-   **Query Builder**: `@abejarano/ts-mongodb-criteria` (v2.0.0) - Custom library for MongoDB queries with DDD patterns
-   **Server Utils**: `bun-platform-kit` modules (CORS, security headers, rate limit, uploads, request context)
-   **Queue System**: Bull (v4.16.5) with Redis
-   **Authentication**: JWT (jsonwebtoken v9.0.2)
-   **Logging**: Pino (v10.0.0)
-   **Request Validation**: `node-input-validator` (used heavily via HTTP middlewares under `src/**/infrastructure/http/validators`)

### Important Notes

-   **No framework-based dependency injection**: Dependencies are injected manually through constructors
-   **HTTP controllers use decorators**: Bun Platform Kit route decorators define endpoints
-   **Manual singleton management**: Repositories use the singleton pattern via `getInstance()`
-   **Pure TypeScript**: Avoid non-essential framework magic outside the HTTP layer; use `reflect-metadata` as required

---

## Architectural Overview

-   **Layered modules**: Each bounded context (e.g., `Church`, `Financial`, `SecuritySystem`) is split into `domain`, `applications`, and `infrastructure` folders under `src/`. This enforces separation between core business logic, use-case orchestration, and framework/IO concerns.
-   **Shared utilities**: Cross-cutting concerns live under `src/Shared/` and are consumed via the `@/Shared/...` alias configured in `tsconfig.json`.
-   **Entry points**:
    -   `src/app.ts` bootstraps the Bun Platform Kit server and registers controllers/modules
    -   `src/queues.ts` provides queue definitions consumed by `StartQueueService`
-   **No framework magic**: Everything is explicit—controller/module registration, manual dependency instantiation, and straightforward TypeScript classes.

---

## Domain Layer Practices

### Entities and Aggregates

-   Domain models (e.g., `src/Church/domain/Church.ts`, `src/Church/domain/Minister.ts`) extend `AggregateRoot` from `@abejarano/ts-mongodb-criteria`
-   Each aggregate declares its own persistence metadata: `static collectionName()` (the MongoDB collection that stores it) and `static relations()` (`{}` when it has no declared relations)
-   Expose factory helpers such as `static create(...)` and `static fromPrimitives(...)` for object construction
-   Keep state in **private fields** with intention-revealing getters and setters
-   The `toPrimitives()` method serializes the entity to a plain object for persistence

Example:

```typescript
import {
  AggregateRoot,
  type AggregateRelations,
} from "@abejarano/ts-mongodb-criteria"

export class Minister extends AggregateRoot {
  static collectionName(): string {
    return "ministers"
  }

  static relations(): AggregateRelations {
    return {}
  }

  private id?: string
  private ministerId: string
  private name: string

  // ... other private fields

  static create(name: string, email: string, ...): Minister {
    const m = new Minister()
    m.name = name
    m.ministerId = IdentifyEntity.get(`minister`)
    return m
  }

  static fromPrimitives(plainData: any): Minister {
    const m = new Minister()
    m.id = plainData.id
    m.name = plainData.name
    return m
  }

  toPrimitives(): any {
    return {
      ministerId: this.ministerId,
      name: this.name,
      // ...
    }
  }
}
```

### Pure Domain Code

-   Domain classes and types **must not import infrastructure code**
-   Depend only on other domain modules, value objects, or shared helpers like `IdentifyEntity` or `DateBR`
-   Keep business logic and validation in the domain layer

### Typed Requests and DTOs

-   User-facing payloads are described with `*.request.ts` or `*.dto.type.ts` files (e.g., `src/AccountsPayable/domain/requests/AccountPayable.request.ts` or `src/Church/domain/type/Church.dto.type.ts`)
-   Reuse or extend these types rather than inlining ad-hoc objects

### Repository Contracts

-   Persistency abstractions live under `domain/interfaces` as `*.interface.ts` (e.g., `IChurchRepository`, `IMinisterRepository`)
-   Example:

```typescript
import { Minister } from "../Minister"
import { Criteria, Paginate } from "@abejarano/ts-mongodb-criteria"

export interface IMinisterRepository {
  upsert(minister: Minister): Promise<void>

  list(criteria: Criteria): Promise<Paginate<Minister>>

  findById(ministerId: string): Promise<Minister | undefined>
}
```

-   Infrastructure must implement these contracts to keep the domain decoupled from data sources

### Exceptions

-   Business errors extend `DomainException` (`src/Shared/domain/exceptions/domain-exception.ts`)
-   Surface typed error codes/messages for controllers
-   Throw domain exceptions instead of generic Errors for business validation issues

---

## Application Layer Practices

### Use-Case Classes

-   Each action is implemented as a class with a single `execute(...)` method (e.g., `src/Church/applications/church/CreateOrUpdateChurch.ts`, `src/Purchases/applications/SearchPurchase.ts`)
-   Dependencies are injected through the **constructor** using domain interfaces or shared services
-   Example:

```typescript
export class SearchPurchase {
  constructor(private readonly purchaseRepository: IPurchaseRepository) {}

  async execute(request: FilterPurchasesRequest): Promise<Paginate<Purchase>> {
    return await this.purchaseRepository.fetch(this.prepareCriteria(request))
  }

  private prepareCriteria(request: FilterPurchasesRequest) {
    // Build Criteria using @abejarano/ts-mongodb-criteria
    const filters = []
    if (request.churchId) {
      filters.push(
        new Map([
          ["field", "churchId"],
          ["operator", Operator.EQUAL],
          ["value", request.churchId],
        ])
      )
    }
    return new Criteria(
      Filters.fromValues(filters),
      Order.fromValues("purchaseDate", OrderTypes.DESC),
      Number(request.perPage),
      Number(request.page)
    )
  }
}
```

### Logging

-   Acquire contextual loggers through `Logger("UseCaseName")` from `src/Shared/adapter`
-   Log significant state transitions (registrations, updates) before delegating to repositories/services

### Orchestration Only

-   Application services coordinate domain entities, repository calls, and other application services (such as queue dispatchers)
-   **Avoid embedding HTTP or database code here**

---

## Infrastructure Layer Practices

### Controllers and Routes

-   Bun Platform Kit controllers (`*.controller.ts`) orchestrate application services and normalize responses via `domainResponse` (`src/Shared/helpers/domainResponse.ts`)
-   Controllers are registered through Bun Platform Kit modules (e.g., `ControllersModule`) and attach middlewares via decorators such as `@Use`
-   Request validation is typically done at the HTTP boundary using `node-input-validator` middlewares (see `src/**/infrastructure/http/validators/*.validator.ts`); invalid payloads usually return `HttpStatus.UNPROCESSABLE_ENTITY` with `v.errors`
-   **Route decorators**: Use Bun Platform Kit decorators to define routes and middleware

### Persistence Adapters (Using @abejarano/ts-mongodb-criteria)

Concrete repositories (e.g., `ChurchMongoRepository`, `AvailabilityAccountMongoRepository`) live under `infrastructure/persistence`, extend `MongoRepository` from `@abejarano/ts-mongodb-criteria`, and implement domain interfaces.

#### Key Features of @abejarano/ts-mongodb-criteria:

-   **MongoRepository**: Base class that provides common CRUD operations
-   **Criteria**: Encapsulates filtering, ordering, and pagination logic
-   **Filters**: Builder for complex query conditions
-   **Operators**: Type-safe query operators (EQUAL, GTE, LTE, CONTAINS, OR, etc.)
-   **Paginate**: Standardized pagination response
-   **AggregateRoot**: Base class for domain entities

Example repository implementation:

```typescript
import { MongoRepository } from "@abejarano/ts-mongodb-criteria"
import { AvailabilityAccount } from "../../domain"
import { IAvailabilityAccountRepository } from "../../domain/interfaces"

export class AvailabilityAccountMongoRepository
  extends MongoRepository<AvailabilityAccount>
  implements IAvailabilityAccountRepository
{
  private static instance: AvailabilityAccountMongoRepository

  private constructor() {
    super(AvailabilityAccount)
  }

  static getInstance(): AvailabilityAccountMongoRepository {
    if (!this.instance) {
      this.instance = new AvailabilityAccountMongoRepository()
    }
    return this.instance
  }

  async upsert(account: AvailabilityAccount): Promise<void> {
    const collection = await this.collection()
    await collection.updateOne(
      { availabilityAccountId: account.getAvailabilityAccountId() },
      { $set: account },
      { upsert: true }
    )
  }

  async one(filter: object): Promise<AvailabilityAccount | undefined> {
    const collection = await this.collection()
    const document = await collection.findOne(filter)
    if (!document) return undefined
    return AvailabilityAccount.fromPrimitives({ ...document, id: document._id })
  }
}
```

#### Repository Patterns:

-   Repositories follow the **Singleton pattern** via `getInstance()` to share MongoDB connections
-   Must pass the aggregate class to `super(...)`; the collection name is declared by the aggregate through `static collectionName()`, so repositories no longer override it
-   Use the native MongoDB driver methods (`findOne`, `updateOne`, `find`, etc.) from the inherited `collection()` method
-   Entity mapping: Convert MongoDB documents to domain entities using `fromPrimitives()` factory method

#### Using Criteria for Queries:

Application services build `Criteria` objects to query repositories:

```typescript
import {
  Criteria,
  Filters,
  Operator,
  Order,
  OrderTypes,
} from "@abejarano/ts-mongodb-criteria"

const filters = []
filters.push(
  new Map([
    ["field", "churchId"],
    ["operator", Operator.EQUAL],
    ["value", churchId],
  ])
)

const criteria = new Criteria(
  Filters.fromValues(filters),
  Order.fromValues("createdAt", OrderTypes.DESC),
  20, // perPage
  1 // page
)

const results = await repository.list(criteria)
```

### Queue Workers

-   Queue handlers implement `IQueue` and are wired through `IListQueue` entries in `src/queues.ts`
-   Provide `useClass`, `inject`, and optional `delay` settings when registering new workers

### Cross-Service Integrations

-   Adapters such as the Google Cloud-aware logger or storage clients belong in `src/Shared/infrastructure` or `src/Shared/adapter`
-   Keep third-party SDK usage out of the domain layer

---

## Error Handling and Background Processing

### Standardized Responses

-   Use `domainResponse` in controllers to translate domain exceptions into `HttpStatus.BAD_REQUEST` responses
-   Push unexpected errors to the `QueueService` for Telegram notifications

### Queues and Scheduling

-   Initialize queues with `StartQueueService(server.getApp(), Queues())` in `src/app.ts`
-   Queue services manage lifecycle (`initialize`, `dispatch`, `shutdown`) through dedicated classes (`QueueRegistry`, `QueueProcessor`, `QueueDispatcher`)

### Cron Jobs

-   Register recurring jobs via `src/Shared/infrastructure/schedule` modules
-   Keep scheduling definitions isolated from business logic

---

## Naming and Coding Conventions

### Files and Classes

-   **Classes & enums**: Use PascalCase filenames and declarations (e.g., `Church.ts`, `ChurchStatus.enum.ts`)
-   **Interfaces & types**: Append `.interface.ts`, `.request.ts`, or `.dto.type.ts` to describe contracts and payloads
-   **Controllers & routes**: Controllers end with `.controller.ts` and routes with `.routes.ts` or `.routers.ts`
-   **Repositories**: Name repositories with the pattern `<Entity>MongoRepository.ts` (e.g., `ChurchMongoRepository.ts`)

### Code Style

-   Keep property names in `camelCase`
-   Prefer explicit type aliases over anonymous objects
-   Use `async/await` for asynchronous operations
-   Follow the repository pattern with singleton instances

---

## Dependency Management

### Manual Dependency Injection

Since this project **does not use NestJS or any DI framework**, dependencies are managed manually:

1.  **Repositories**: Use singleton pattern via `getInstance()`
    
    ```typescript
    const repository = ChurchMongoRepository.getInstance()
    ```
    
2.  **Use Cases**: Instantiate with required dependencies
    
    ```typescript
    const useCase = new CreateChurch(ChurchMongoRepository.getInstance())
    ```
    
3.  **Controllers**: Instantiate use cases in controller methods
    
    ```typescript
    export class ChurchController {
      async create(req: Request, res: ServerResponse) {
        const useCase = new CreateChurch(ChurchMongoRepository.getInstance())
        const result = await useCase.execute(req.body)
        return domainResponse(result, res)
      }
    }
    ```
    

### Path Aliases

The project uses `tsconfig-paths` for module resolution. Available aliases:

-   `@/Shared/*` → `src/Shared/*`
-   Other bounded contexts are referenced by relative paths

---

## Testing Practices

-   Tests use the Bun test runner (`bun test`), configured in `bunfig.toml`
-   Run tests with: `bun test` (or `npm test`)
-   Tests should follow the same layered architecture
-   Mock repositories at the infrastructure boundary
-   Focus on testing business logic in use cases

---

## Database Queries with @abejarano/ts-mongodb-criteria

### Available Operators

-   `Operator.EQUAL`: Exact match
-   `Operator.GTE`: Greater than or equal
-   `Operator.LTE`: Less than or equal
-   `Operator.CONTAINS`: Partial string match
-   `Operator.OR`: Logical OR condition
-   `Operator.IN`: Value in array
-   `Operator.NOT_EQUAL`: Not equal

### Complex Queries with OR Conditions

```typescript
const searchConditions: OrCondition[] = [
  { field: "name", operator: Operator.CONTAINS, value: searchTerm },
  { field: "email", operator: Operator.CONTAINS, value: searchTerm },
]

filters.push(
  new Map([
    ["field", "search"],
    ["operator", Operator.OR],
    ["value", searchConditions],
  ])
)
```

### Pagination

All list queries return a `Paginate<T>` object:

```typescript
{
  count: number,      // Total records
    nextPag
:
  number,    // Next page number
    results
:
  T[]        // Array of entities
}
```

---

## Skills

Load the `develop-backend` skill when performing backend engineering tasks. Use the skill tool: `skill(name="develop-backend")`

---

## References

-   **@abejarano/ts-mongodb-criteria**: [GitHub Repository](https://github.com/abejarano/ts-mongo-criteria)
-   **MongoDB Native Driver**: [Documentation](https://mongodb.github.io/node-mongodb-native/)
-   **bun-platform-kit**: [Documentation](https://github.com/abejarano/bun-platform-kit)

---

## Summary

This is a **pure TypeScript DDD application** with a thin HTTP framework layer:

-   ✅ Uses Bun Platform Kit for HTTP routing
-   ✅ Uses MongoDB native driver with `@abejarano/ts-mongodb-criteria` for queries
-   ✅ Manual dependency injection via constructors and singletons
-   ✅ Clean separation between domain, application, and infrastructure layers
-   ❌ No NestJS
-   ❌ No framework-based dependency injection
-   ✅ Uses decorators for HTTP routes and controllers

## Bounded Contexts

### ChurchContext

-   Directorio: `src/Church`
-   Entidades: Church, Member, Minister
-   Depende de: `Shared`
-   Publica eventos lógicos (a nivel de app): MemberRegistered, ChurchCreated

### SecurityContext

-   Directorio: `src/SecuritySystem`
-   Entidades: User, Role, Permission
-   Depende de: `Shared`, `Church` (cuando vincula memberId)

### FinanceConfigContext

-   Directorio: `src/Financial`
-   Submódulos:
    -   availabilityAccount
    -   costCenter
    -   financialConcept
    -   contributions (OnlineContributions)
-   Depende de: `Church`, `Shared`

### TreasuryContext

-   Directorios:
    -   `src/AccountsPayable`
    -   `src/AccountsReceivable`
    -   `src/Financial/applications/financeRecord`
    -   `src/Financial/applications/dispatchers`
    -   `src/Financial/applications/jobs`
    -   `src/ConsolidatedFinancial`
-   Depende de: `FinanceConfigContext`, `Church`, `Shared`

### BankingContext

-   Directorio: `src/Banking`
-   Depende de: `FinanceConfigContext`, `TreasuryContext` (via interfaces), `Shared`

### PatrimonyContext

-   Directorio: `src/Patrimony`
-   Depende de: `Church`, `Shared`

### PurchasesContext

-   Directorio: `src/Purchases`
-   Depende de: `FinanceConfigContext`, `TreasuryContext`, `Shared`

### ReportsContext

-   Directorio: `src/Reports`
-   Depende de: `TreasuryContext`, `FinanceConfigContext`, `BankingContext`, `Shared`

```text
Church, Security, World
        ↓
   FinanceConfig (Financial: concepts, accounts, cost centers)
        ↓
   Treasury (AccountsPayable, AccountsReceivable, FinancialRecords, Consolidated)
        ↓
   Banking (Bank, BankStatements, Movements)
        ↓
   Reports, Patrimony, Purchases
```

---

## Reference Documentation

The following files contain additional context and may be loaded on demand:

File

Content

`ARCHITECTURE.md`

Full architecture overview, dependency flow, layer responsibilities, anti-patterns

`README.md`

Project overview, features, local setup instructions

`DATABASE.md`

MongoDB query patterns using `@abejarano/ts-mongodb-criteria` (Criteria, operators, pagination)

`docs/financial-record.md`

FinancialRecordStatus lifecycle & FinancialRecordSource enum

`docs/Flow_CxP_FinancialRecords.md`

Accounts Payable → financial records flow

`docs/bank-statement-reconciliation.md`

Bank reconciliation pipeline (import, auto-match, manual link)

`docs/system_features.md`

Complete functional catalog of all system features

`docs/financial_concepts_structure.md`

Financial concept catalog with statement categories and boolean indicators

`docs/accounts-payable-payloads.md`

Accounts Payable API payload cookbook (tax scenarios, installments)

`docs/patrimony-assets-postman.md`

Assets module Postman examples (CRUD, disposal, inventory)