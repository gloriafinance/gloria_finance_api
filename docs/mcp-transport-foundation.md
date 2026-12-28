# MCP-DEV-01 · Fundamento de transporte MCP

## Decisión técnica

Mantener el MCP dentro del repositorio y reutilizar el runtime Bun. El transporte usa `@modelcontextprotocol/server` **2.6.0** y su API Web nativa (`createMcpHandler`, `Request`, `Response`). La factoría explícita de servidores permite registrar las herramientas una vez para ambas versiones del protocolo:

- MCP `2026-07-28`: negociación con `server/discover` y sobre por solicitud.
- MCP `2025-11-25`: Streamable HTTP stateless, con el fallback estándar del SDK. No se crean sesiones persistentes. Es una decisión explícita de interoperabilidad MCP, no un alias o transición del API REST.

El modo de respuesta por defecto del SDK (`auto`) conserva las notificaciones y respuestas SSE. No se fuerza JSON ni se materializa el cuerpo con `arrayBuffer()` o `text()`.

### Integración con Bun Platform Kit 1.3.0

`src/app.ts` arranca el servidor con `ChurchBankingWebhookBunAdapter`, que extiende `BunWebSocketAdapter`. Este último expone `beforeFetch(request, server, next)`, ejecutado por `Bun.serve` antes de convertir la solicitud a `ServerRequest` y ejecutar sus parsers y rutas. Ya se usa en `SocketIOService` para Socket.IO.

El transporte preparado en `src/Shared/infrastructure/mcp/McpHttpTransport.ts` usa esta forma de integración: procesa únicamente la ruta exacta `/mcp` con el SDK y delega las demás solicitudes sin tocarlas. Retorna el `Response` nativo y dispone de `close()` para el ciclo de vida del SDK. Los tests ejecutan el adapter real y prueban que un mensaje de progreso llega mientras la herramienta aún está esperando, antes de su respuesta final. También verifican que las rutas ajenas a MCP conservan su parser y response habituales.

No se implementa un controlador MCP convencional sobre `ServerRequest`/`ServerResponse`: en 1.3.0 el parser JSON del toolkit consume el cuerpo antes de la ruta. El SDK acepta `parsedBody`, pero el API público de `ServerResponse` no expone un contrato de respuesta streaming equivalente a `Response` nativo. Un puente que utiliza `response.arrayBuffer()` retrasa el envío hasta terminar el stream, por lo que se descarta. El hook Web nativo evita esa capa por completo.

## Alcance de seguridad y siguiente paso (MCP-DEV-02)

**Esta entrega no habilita la ruta `/mcp` en producción.** No modifica `src/app.ts` ni el adapter existente, no arranca otro proceso y no registra herramientas de negocio. La herramienta `get_church_context` y sus datos sintéticos existen exclusivamente en tests. No se leen ni escriben datos del ERP.

`beforeFetch` precede a los módulos `SecurityModule`, `CorsModule`, `RequestContextModule`, `RateLimitModule`, los parsers y los middlewares de permisos de los controladores REST. Por ello, no se debe montar MCP en el servidor productivo hasta que se implemente y verifique explícitamente en esa frontera:

- autenticación OAuth y validación de token, identidad de usuario/iglesia derivada de credenciales verificadas y aplicada también a la ejecución de cada herramienta;
- permisos existentes (RBAC), validación de origen/host y política CORS donde aplique;
- límites de solicitudes/cuerpo, rate limiting y trazabilidad/auditoría, con cierre de recursos en el ciclo de vida del servidor.

El SDK no autentica por sí solo; la integración futura debe pasarle el `authInfo` validado. Las futuras herramientas deberán llamar a los casos de uso del dominio, no acceder directamente a MongoDB ni confiar en un `churchId` proporcionado por el cliente. No se introducen stubs de seguridad ni flags de transición en esta entrega.

## Validación

```bash
bun test test/Shared/infrastructure/mcp/McpHttpTransport.spec.ts
```

Los tests cubren clientes SDK reales en ambos protocolos, `tools/list` y `tools/call`, rechazo de argumentos ajenos al contrato sin ejecutar la herramienta, errores del protocolo, rutas no-MCP y streaming SSE nativo con cierre. Runtime verificado: Bun 1.5.0. Dependencias fijadas: SDK servidor y cliente 2.6.0 (cliente solo en desarrollo); Zod 4.6.7 (solo en desarrollo, para el schema sintético).

El fundamento de grants, identidad y RBAC vigente se describe en [MCP-DEV-02.1](mcp-grant-foundation.md). Sus gates 02.2 y 02.3 siguen siendo obligatorios antes de montar el transporte.

La composición de seguridad y su política de lecturas vigentes están en [MCP-DEV-02.3A](mcp-security-composition.md); 02.3B aún debe completar la frontera HTTP antes de montar MCP.

La frontera interna autenticada y sus requisitos edge pendientes se documentan en [MCP-DEV-02.3B](mcp-http-boundary.md).
