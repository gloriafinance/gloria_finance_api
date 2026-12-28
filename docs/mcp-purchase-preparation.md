# MCP · Preparar compra pagada

Herramientas list_purchase_options, prepare_purchase, get_purchase_operation_status.
Permiso ERP existente purchases:manage; scope mcp:purchase:prepare.
El borrador no crea movimientos. La persona confirma en Gloria Finance con el
comprobante original; los tipos del formulario manual son PDF/JPG/JPEG/PNG/WebP
y límite de 10 MiB, sujeto a los límites de carga del ERP. No se admite una URL,
ruta ni identidad enviada por el agente. La lectura de PDF fiscal del formulario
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

Probar con el runner existente: bun test test/SecuritySystem/infrastructure/McpPurchase.spec.ts
y la prueba SDK/Mongo sintética existente
test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts
(filtro prepares paid purchases), con un replica set local descartable.
