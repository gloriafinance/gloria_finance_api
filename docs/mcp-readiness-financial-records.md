# MCP-DEV-03.1 · Listado de registros financieros

La herramienta de lectura todavía **no se registra ni se publica**. El caso existente `FetchingFinanceRecord` llama a `FinanceRecordMongoRepository.list` con Criteria; también el exportador REST usa la misma preparación de filtros. No se añade una consulta MCP paralela ni se modifica el detalle por identificador.

## Contrato de fecha y pertenencia

El [frontend guía (main ec10ec1)](https://github.com/gloriafinance/gloria_finance_front/blob/ec10ec1e81d15391b2227106cc2e09bff0976e3a/docs/frontend_guide.md) y el [servicio de registros/listado y exportación](https://github.com/gloriafinance/gloria_finance_front/blob/ec10ec1e81d15391b2227106cc2e09bff0976e3a/src/services/financialRecordsApiService.ts) envían fechas calendario `YYYY-MM-DD`. El filtro existente toma el prefijo UTC del día y no la competencia contable del pago recurrente; conserva esa semántica, sin convertir a zona local del servidor. Ahora el contrato de aplicación expresa el día como string, exige días reales (sin rollover ni truncar timestamps) y permite ausencia de cada extremo para el consumidor REST. La fecha inicial incluye 00:00:00.000 UTC; final incluye 23:59:59.999 UTC, también cuando solo se pasa un extremo. Fechas invertidas y valores inválidos se rechazan. Se conserva la lista de estados (incluidos VOID/PENDING); la presencia en un listado no implica movimiento efectivo de caja.

La iglesia no es un filtro opcional. Debe ser un identificador no vacío, y está siempre presente en el Criteria de igualdad exacta. En REST el controlador deriva `churchId` de la autenticación, sobreescribiendo cualquier valor de query. Bun Platform Kit 1.3.0 entrega parámetros query como strings (o arrays si se repiten), por lo que el controlador decodifica enteros positivos decimales estrictos; en la aplicación page/perPage son números enteros positivos seguros, sin coerciones. El exportador conserva su paginación de 1000. No se cambia la política de acceso del detalle REST ni se amplía este cambio a otros endpoints. Se reutiliza el índice existente `idx_full_record_scan` (churchId/date/status/type).

## Gate para DEV-04

- `list_financial_records` debe exigir scope explícito de lectura financiera aprobado en el catálogo y permiso RBAC exacto `financial_records:read` (permiso real del endpoint de listado), con autorización vigente por llamada y tenant **solo** de `McpIdentity`. Nunca delegar al controlador REST ni usar sus DTO crudos.
- Schema estricto: inicio y fin requeridos como días válidos UTC, intervalo inclusivo máximo 366 días, page entero 1–1000, perPage entero 1–50; rango invertido, valores no numéricos, campos externos y cualquier selector de tenant rechazados antes del caso de uso. Estos límites de MCP son un gate del futuro adapter DEV-04; no se imponen arbitrariamente al exportador REST.
- Proyectar exclusivamente fecha, importe, símbolo de la cuenta registrada, tipo, estado y nombre de concepto (si existe). Si se necesita etiqueta de cuenta, solo su nombre; no identificadores internos, descripciones libres, PII, actor, referencias, comprobantes ni objetos de cuenta/concepto. No sumar divisas. No inventar símbolo ni importe si el origen no es válido.
- El listado usa `date DESC` y el contrato `count/nextPag/results`. Criteria 2.3.0 admite un solo Order en `list` (sort compuesto solo en `many`, que no pagina); no se promete desempate determinista para fechas idénticas ni snapshot estable entre páginas. Si se exige paginación estable por cursor/empates, es trabajo explícito posterior de Criteria, no un query ad hoc.
- `FindOneFinanceRecord` busca únicamente por `financialRecordId` y el GET detalle REST no añade tenant. Es un hallazgo independiente (IDOR potencial si se conoce un ID ajeno); queda fuera de la primera ola y de este PR. No registrar herramienta de detalle hasta corregir ese origen.

## Pruebas

```bash
bun test test/Financial/applications/financeRecord/FetchingFinanceRecord.spec.ts test/financial-report.spec.ts
MONGO_TEST_URI='mongodb://127.0.0.1:27017/?replicaSet=rs0' bun test test/Financial/integration/listFinanceRecords.integration.spec.ts
```

Pruebas reales en base sintética aislada: dos iglesias con IDs similares y dos símbolos, fechas exactas en los límites del día UTC, estado pendiente/anulado, filtros combinados/unilaterales y count/página. El controlador REST se ejercita con query strings y tenant autenticado sintético; la prueba del caso de uso y el repositorio no depende de un mock de Mongo.
