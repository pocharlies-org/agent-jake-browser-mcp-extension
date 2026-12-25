# ARCHITECTURE.md — agent-jake-browser-mcp-extension

> Extensión MV3 de Browser Harness (canónico: `pocharlies-org/agent-jake-browser-mcp-extension`, tronco `master`).
> Escrito por `developer` en INFRA-386 (primer commit de M1B); el `architect` lo revisa y es quien lo mantiene.

## 1. Clientes y versiones

| cliente | repositorio | versión / contrato | cómo llega |
|---|---|---|---|
| Extensión de Chrome (Chrome ≥116) | este repo (`packages/core`) | contrato `docs/contracts/browser-harness-v3.md` (negociado); `-v2.md` y `-v1.md` **deprecated** | zip descargable del servidor (`/download`), parea por `/pair` |
| Servidor MCP | `pocharlies-org/agent-jake-browser-mcp-server` | misma `PROTOCOL_VERSION` y mismo catálogo (digest exacto) | imagen del repo k8s |
| Casas | `packages/house-pocharlies`, `packages/house-staticduo` | adaptadores sobre core | composición |

## 2. Dependencias, en ambos sentidos

- **Depende de** — `@agent-jake-browser/protocol`, fuente **solo** en `packages/protocol` del servidor; aquí llega como
  tgz vendorizado (`vendor/protocol/*.tgz` + `vendor/protocol/provenance.json`, hash SHA-256 y digest de catálogo).
  Sin registry, sin firmas: integridad por hash fijado.
- **Dependen de ella** — el servidor (wire WS), INFRA-413 (ciclo de vida de ventana por sesión en `tab-manager.ts`,
  que consume `sessionId`/`tabHandle` de la petición y no inventa mapa de sesión) y el updater DGX-147/309 (hoy en los forks).
- `core` nunca importa una casa (CI: grep `house-pocharlies|house-staticduo|op-safe` = 0 sobre `packages/core`).

## 3. Stack

Node 22, TypeScript, Vite + `@crxjs/vite-plugin`, vitest, Playwright para MV3.

## 4. Componentes compartidos

| concepto | pieza canónica | ruta |
|---|---|---|
| Mensajes, errores, versión, límites | `@agent-jake-browser/protocol` | `vendor/protocol/` (origen: servidor `packages/protocol`) |
| Máquina de estados del WS | `ws-client.ts` + `connection-state.ts` | `packages/core/src/background/` |

## 5. Cómo se construye aquí

Estados: DISCONNECTED → CONNECTING → NEGOTIATING → READY; fallos transitorios → RETRY_WAIT; fallos de
auth/protocolo/catálogo → BLOCKED hasta cambio de configuración o reintento explícito. OPEN no es «conectado»:
solo un `hello_ack` validado. Cada callback captura su socket y generación. Sin fallback al wire legacy.

## 6. Tests

`npm run typecheck`, `npm run test:unit` (vitest, incluye `test:composition`), `npm run build`.
Los tests del wire legacy no se editan; los negociados van al lado.

Contrato de versión (INFRA-390): `vendor/protocol/version-matrix.json` es la misma matriz del servidor (idéntica byte a
byte; el job `contract` del servidor lo comprueba y compara el tgz vendorizado con su pack). `tests/handler-parity.test.ts`
exige un handler por cada tool del catálogo del protocolo que atiende el navegador, y ninguno más (excepciones declaradas y
con test de honestidad: `browser_run_code_unsafe` → INFRA-719; `browser_passkey` pendiente del guard WebAuthn, INFRA-721). `tests/vendor-protocol.test.ts`
fija que el protocolo vendorizado es el único sitio de esquemas: los que la extensión aún tiene (hasta M1B.3) están listados y
ninguno crece ni aparece uno nuevo.

## 7. CI/CD

`.github/workflows/ci.yml` (verifica) y `.github/workflows/publish.yml` (publica) en runners **`arc-k8s`**. Sin
despliegue ni imagen desde aquí.

**Cómo se publica la extensión (INFRA-1727).** Al fusionar en `master`, `publish.yml` construye el zip de `dist/`
(el `outDir` real de vite es el `dist/` de la raíz, no `packages/core/dist`) y deja dos objetos en el almacén
versionado — bucket privado de OVH `agent-jake-pocharlies`, región `sbg`, path-style, prefijo `extension/`:

- `extension/builds/<build>/agent-jake-browser-extension.zip` — inmutable por build, sin `config.json` (el servidor
  inyecta el suyo al servir), con `manifest.json` estampado a `<version del package>.<build>`.
- `extension/latest.json` — el puntero: `version`, `build`, `sha` (commit git corto), `publishedAt` y `zipSha256`.
  Los cuatro primeros son el contrato que valida `published-extension.ts` del servidor; `zipSha256` es aditivo.

**De qué vive el servidor.** `agent-jake-browser-mcp-server` lee `latest.json` del almacén y sirve por `/download` el
zip de ese `build` (INFRA-1727 pieza 2). El PVC `/data/extension` del pod queda solo para los tokens de pareo: ya no
es el almacén de la extensión. El pod de chrome la sigue bajando de `/download` en su `initContainer`.

**El build es monótono, no el contador del repo** (`scripts/lib/next-build.mjs`, testeado en
`tests/next-build.test.ts`): `max(último publicado, commits del tronco) + 1`. El último publicado se lee del propio
almacén y, estando el almacén vacío, del `/download` del servidor. Si no se puede leer ninguno de los dos, el job
**falla y no publica**. El orden de escritura es zip primero y `latest.json` al final, y el job verifica el zip
re-descargándolo tras subirlo. El subusuario de CI está acotado a PutObject+GetObject sobre `extension/*` (sin
ListBucket ni HeadObject), así que el job no comprueba antes si la clave ya existe: el build es estrictamente mayor
que el del último `latest.json` y `concurrency` serializa el job. Sin ListBucket, OVH responde 403 (no 404) a la
lectura de una clave inexistente: el job lo lee como almacén vacío.

**Ancla medida (11-12-2026).** La primera publicación canónica — run 48839081433, commit `54fbf9c` — publicó la build
**256** (`2.4.0.256`) partiendo de la 255 servida por el camino viejo: la regla de arriba funcionó como se diseñó (255
publicado > contador del tronco → 256, no 74). Medido en vivo tras el despliegue (INFRA-1727 pieza 3): el
`latest.json` que sirve el servidor lleva `sha 54fbf9c` = el commit del run, el zip del bucket casa con su
`zipSha256`, y lo servido por `/download` es ese zip con el `config.json` del servidor inyectado.

## 8. Trampas

- Forks (`jibanez-staticduo/*`) ≠ canónico (`pocharlies-org/*`).
- `ajb.connectionId` ya guardado se lee como `installationId` (pista, nunca autoridad).
- El token nunca va en la URL del WebSocket (INFRA-1931): va en `Sec-WebSocket-Protocol` (`ajb` +
  `ajb.token.<base64url>`). Un servidor que no conteste `ajb` hace fallar la conexión en Chrome: el servidor se despliega
  antes que la extensión.
- Un service worker MV3 pierde globales: nunca persistir READY como verdad.
- **Publicar ≠ todos los navegadores actualizados** (INFRA-1727). El 11-12 estaba servida la build **255** (del repo
  del que venía esto) y el contador por commits de este tronco iba por **74**: una extensión instalada compara el
  número de build, así que publicar 74 habría dejado el zip nuevo servido y a las instaladas sin actualizarse. De ahí
  la regla de §7. Y el pod de chrome recoge el zip solo al arrancar (`initContainer`): la build nueva llega a las
  sesiones creadas después del reinicio del pod, no a las vivas.
