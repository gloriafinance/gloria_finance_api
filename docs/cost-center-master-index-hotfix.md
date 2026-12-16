# Hotfix de maestros de centros de costo

Las migraciones `20261216120000-add-financial-master-unique-indexes.js` y
`20261216130000-repair-financial-master-unique-indexes.js` sanean
duplicados equivalentes de `cost_centers_master`, conserva los documentos
eliminados en `cost_centers_master_migration_backup`, normaliza `month` y
`year`, y crea el índice único `{ churchId: 1, costCenterMasterId: 1 }`.

## Recuperación de un despliegue fallido

1. Detener el proceso de migraciones y no ejecutar escrituras manuales sobre
   `cost_centers_master`.
2. Consultar el error. Si indica información financiera diferente, conservar
   todos los documentos y resolver el conflicto fuera de producción antes de
   reintentar; la migración aborta antes de borrar duplicados en ese caso.
3. Si el error ocurrió después del saneamiento, revisar
   `cost_centers_master_migration_backup`. La migración es idempotente y puede
   reintentarse: no vuelve a borrar un documento cuyo respaldo ya existe.
4. Si es necesario recuperar un documento eliminado, restaurar manualmente el
   campo `document` del respaldo usando su `_id`, validar primero que no exista
   un maestro vigente para la misma pareja `churchId/costCenterMasterId`, y
   ejecutar después la migración para que el índice vuelva a quedar consistente.
5. No eliminar la colección de respaldo hasta cerrar la revisión financiera y
   conservar el respaldo operativo definido por el procedimiento de base de
   datos.

La migración no se ejecutó contra producción como parte de este cambio. El
despliegue debe tomar un respaldo operativo de MongoDB y ejecutar ambas
migraciones pendientes con el procedimiento habitual de `migrate-mongo`. La
segunda migración existe porque `useFileHash: false` no vuelve a ejecutar un
archivo cuyo nombre ya figura en el changelog.
