# MCP · Preparar compra pagada

Herramientas list_purchase_options, prepare_purchase, get_purchase_operation_status.
Permiso ERP existente purchases:manage; scope mcp:purchase:prepare.
La flag única `MCP_PURCHASE_ENABLED` habilita preparación y registro delegado;
`mcp:purchase:record` exige consentimiento OAuth independiente. No se amplían
los permisos de conexiones existentes. La confirmación first-party sigue
disponible sin autorización de registro delegado.
El borrador no crea movimientos. La persona puede confirmar en Gloria Finance con el
comprobante original; los tipos del formulario manual son PDF/JPG/JPEG/PNG/WebP
y límite de 10 MiB, sujeto a los límites de carga del ERP. La preparación no
admite una URL, ruta ni identidad enviada por el agente. La lectura de PDF fiscal del formulario
manual sigue siendo readPurchaseFromPdfs; el MCP no crea un extractor paralelo.

La selección reutiliza SearchAvailabilityAccountByChurchId,
SearchCostCenterByChurchId, FindFinancialConceptsByChurchIdAndTypeConcept
y los finders exactos ya existentes. La preparación del archivo comparte
preparePurchasePayload con el controlador manual (merge, mes y almacenamiento).
RecordPurchase.execute(request) conserva exactamente su transacción existente.
MCP usa la identidad interna determinística mcp:<operationId> en sessionId;
no simula una sesión de Assistance ni expone ese campo al agente o REST.
La confirmación personal persiste el comprobante elegido y estado CONFIRMING
antes de registrar. El reintento usa el mismo archivo e identidad; no se puede
cancelar ni expirar un registro iniciado como si no se hubiera ejecutado.
El caso de uso verifica el replay y el recibo se recupera de su compra real.
Si se renombra la cuenta, concepto o centro seleccionado, el MCP rechaza la
confirmación tras la carga y antes del claim; al reanudar, solo comprueba los
nombres cuando todavía no existe la compra. La comprobación pertenece a la
frontera MCP, no a la transacción contable: no impide un cambio concurrente
posterior a la consulta. El replay de una compra ya registrada no se altera.

Probar con el runner existente: bun test test/SecuritySystem/infrastructure/McpPurchase.spec.ts
y la prueba SDK/Mongo sintética existente
test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts
(filtro prepares paid purchases), con un replica set local descartable.

Si el mes se cierra después de iniciar la confirmación, o falta una condición
válida al reanudar, el caso de uso rechaza el registro y no altera el ledger.
CONFIRMING conserva el comprobante y la identidad; corregir la condición y
reanudar la misma operación, no crear otro borrador. La autorización se exige
nuevamente. Si el grant original fue revocado de forma permanente, no se reasigna
el borrador a una nueva conexión: consultar el registro en ERP antes de intentar
otra operación, pues una confirmación anterior podría haber sido comprometida.


## Registro delegado (DEV11.3)

`confirm_purchase({operationId,file?})` utiliza solo el borrador inmutable de la
misma conexión (usuario, iglesia, cliente y grant). Para PENDING el comprobante
original es obligatorio; `file` es opcional en el schema de protocolo porque
CONFIRMING reanuda el archivo ya persistido, y CONFIRMED devuelve su recibo
sin redescargar ni reemplazarlo. El grant/identidad/RBAC se revalida antes y
después de la descarga y antes del claim después del upload. No se aceptan
valores contables nuevos en la confirmación. El scope nuevo exige
`purchases:manage`. La autorización OAuth delegada no permite comprobar
un gesto humano por cada acción.

La descarga utiliza el adaptador de comprobantes DEV11.9
([seguridad del archivo](mcp-expense-receipt-download.md)). La factura
original única conserva los bytes entregados por el host; el servicio
`mergePdfFilesService` retorna el archivo sin conversión cuando recibe
exactamente uno. Se reutilizan `McpPurchasePreparation.confirm`,
`preparePurchasePayload`, la carga y claim CONFIRMING existentes y
`RecordPurchase`. No se duplica almacenamiento ni contabilidad.

El test SDK/Mongo local sintético adicional verifica comprobante obligatorio,
cliente/grant exacto, saldo, mismo recibo y un único upload/registro incluso si
se interrumpe la persistencia del recibo. Aún requiere replica set descartable.
