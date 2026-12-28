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
RecordPurchase.execute acepta la transacción de confirmación para que el
registro y el recibo MCP se comprometan juntos. El camino normal sigue abriendo
su propia transacción y mantiene el replay de Assistance antes de validar
catálogos. No se usa sessionId de Assistance como identidad MCP.

Probar con el runner existente: bun test test/SecuritySystem/infrastructure/McpPurchase.spec.ts
y la prueba SDK/Mongo sintética existente
test/SecuritySystem/infrastructure/McpHttpBoundary.integration.spec.ts
(filtro prepares paid purchases), con un replica set local descartable.
