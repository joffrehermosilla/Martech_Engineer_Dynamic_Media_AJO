# Recorrido en navegador por rol (Fase C1)

Fecha: 2026-12-03. Hub en `APP_EXECUTION_MODE=local`, puerto 3100, archivo local temporal. Chrome con la extensión de Claude.

Método: login de cada usuario demo por `/api/auth/login`, `showApp()` y `switchTab()` en cada pestaña visible del rol. Se registraron las respuestas HTTP ≥ 400, los avisos (`showToast`) y los errores de JavaScript que no estaban ya en HEAD.

| Rol | Pestañas recorridas | Respuestas ≥ 400 | Avisos | Errores nuevos | Botones Aprobar/Rechazar |
|---|---|---|---|---|---|
| ADMIN | 13 | 0 | 0 | 0 | 2 (hay 1 asset pendiente) |
| MARTECH_DAM | 9 | 0 | 0 | 0 | 0 |
| MARTECH_TEMPLATE | 11 | 0 | 0 | 0 | 0 |
| VCD | 5 | 0 | 0 | 0 | 0 |
| VIEWER | 1 | 0 | 0 | 0 | 0 |

## Aprobar y rechazar (ADMIN)

| Caso | Resultado |
|---|---|
| Cancelar el `prompt()` de aprobar o rechazar | 0 peticiones enviadas |
| Rechazar con motivo vacío | 0 peticiones; aviso "Indique el motivo del rechazo." |
| Servidor: rechazar sin motivo | 400 (`test_security_routes.mjs`) |

## apiFetch

| Caso | Resultado |
|---|---|
| VCD pide `/api/providers` | 403; aviso "Su rol no tiene permiso para esta acción." |
| Token caducado | 401; se borra el token, aviso de sesión caducada y recarga. No se llama a `confirm()` |

## Flow Studio servido por el Hub (`/flow_studio/index.html`)

| Caso | Resultado |
|---|---|
| Con sesión de VCD | 6 plantillas; cada plantilla carga su propio preview (título distinto en las 3 probadas); "generar" devuelve 63 562 bytes |
| Sin sesión | El iframe muestra "Inicie sesión en el Agent Hub y vuelva a abrir Flow Studio." |

## Errores de consola anteriores a C1 (también en HEAD `637409e`)

Se comprobó levantando HEAD en un worktree temporal (puerto 3101) con el mismo rol:

- `SyntaxError: Unexpected identifier 'Archivo'` (dos veces al cargar).
- `ReferenceError: compositorLayers is not defined` en `initCompositor`: la variable no se declara en ningún sitio, así que el compositor no funciona.
- `ReferenceError: isDraggingLayer is not defined`.

Van al gap report (Fase E).
