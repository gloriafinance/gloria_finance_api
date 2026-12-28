# MCP: registrar gastos manuales ya pagados

Opt-in independiente: `MCP_EXPENSE_ENABLED=false` por defecto. No modifica los
seis tools de lectura ni los contratos de ingreso. Scope explícito
`mcp:expense:prepare` y permiso ERP vigente `financial_records:create`.
Un cliente anterior no recibe nuevos permisos por activar el flag.

## Contrato
- `list_expense_options({})`: cuentas activas CASH/BANK/WALLET, conceptos
  OUTGO activos y centros de costo activos de la iglesia autenticada. IDs
  de negocio y nombres; cuenta incluye tipo y símbolo. No elegir nombres
  ambiguos, no datos bancarios, responsables ni PII. Catálogo completo
  limitado a 1000 y resultado MCP a 64 KiB.
- `prepare_expense({availabilityAccountId,financialConceptId,costCenterId,symbol,amount,date,description?})`:
  monto JSON number finito positivo, fecha UTC YYYY-MM-DD real,
  símbolo exacto de la cuenta, centro obligatorio. El core valida el período contable al confirmar.
  No recibe actor, iglesia, estado, referencia, voucher ni URL de archivo.
  El registro manual REST admite comprobante opcional; este flujo no
  introduce upload ni usa extracción de Telegram. Devuelve solo borrador
  PENDING, resumen, URL first-party y expiración de 15 minutos.
- `get_expense_operation_status({operationId})`: binding exacto usuario,
  iglesia, cliente y grant. Solo CONFIRMED implica recibo.

La página first-party muestra el contenido sin ejecutar pagos. El usuario
autentica y confirma expresamente un gasto YA pagado. La autorización fresh
y el CAS siguen el patrón del ingreso; reconsulta cuenta, concepto y centro
de costo activos y compara las etiquetas, tipo y símbolo mostrados. El CAS
y el core `CreateFinancialRecord` se ejecutan en una sola transacción, con
OUTGO/MANUAL/CLEARED, actor y tenant derivados del servidor. El core
descuenta saldo, actualiza los dos maestros y para BANK registra el retiro
contable interno. No realiza transferencias, pagos ni conciliación externos.
Ante fallo rollback; ante resultado desconocido consultar la misma operación.
Cancelar o expirar borrador no toca ledger; después de confirmar no se puede
anular desde MCP. La colección nueva `mcp_expense_operations` es independiente
de los ingresos, sus índices se crean únicamente con scope habilitado.
No TTL que borre recibos.

## Reutilización

Catálogos: SearchAvailabilityAccountByChurchId, FindFinancialConceptsByChurchIdAndTypeConcept y SearchCostCenterByChurchId. Selección en el adaptador MCP: SearchAvailabilityAccount, FindFinancialConceptByChurchIdAndFinancialConceptId y FindCostCenterByCostCenterId. El registro se delega a CreateFinancialRecord, igual que manual y Telegram, sin pasar por identidad ni extracción Telegram. El borrador y su confirmación son estado exclusivo del protocolo, no otro flujo de negocio.
