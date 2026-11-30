 # Comal Core KDS  

Frontend de cocina basado en el informe Typst `rep.txt` del proyecto y en el estilo de
`cllient_server-code-base`. Repositorio Git local independiente, implementado
con Next.js App Router, React, TypeScript y Tailwind CSS.

## Ejecutar

Requiere Node.js 22.12 o superior y npm.

```powershell
cd kds
npm ci
npm run dev
```

Abre http://localhost:3000. Para revisar solo la interfaz con órdenes de
ejemplo, sin Comal ni ESP32, abre http://localhost:3000/?preview=1.
La vista previa permite navegar con las flechas, Enter, 0 y *; las acciones
que cambian órdenes requieren la conexión real. No inicia Bluetooth.

Para verlo desde el teléfono en la misma red:

```powershell
npm run dev -- --hostname 0.0.0.0
```

La vista visual puede abrirse por IP, pero Web Bluetooth exige un contexto
seguro: para la demostración conectada en el teléfono usa la dirección HTTPS
del KDS (por ejemplo, el despliegue en Vercel). En la computadora, localhost
es válido. Se necesita Chrome compatible con Web Bluetooth.

## Alcance

- Órdenes activas con productos, cantidades, notas, tiempo transcurrido y selección.
- Inicio de preparación, producto completado, prioridad y orden lista.
- Órdenes listas con recuperación a preparación.
- Resumen de cantidades pendientes, excluyendo productos completados.
- Control visual de silencio y navegación por selección, sin controles táctiles.

La pantalla recibe las órdenes por BLE desde el cliente SERVER de Comal, a
través del ESP32. El programa de la placa está en ../esp32_code/kds_bridge/.
La pantalla inicial muestra únicamente el botón Vincular bajo la marca.
La conexión inicial requiere seleccionar KDS-BLE en el navegador; después
se opera con las teclas físicas. No hay botones de acciones en la pantalla
operativa. START, ITEM_DONE, RUSH, BUMP y RECALL se reflejan inmediatamente
de forma provisional. Las acciones se envían en una cola FIFO, una por vez,
y se concilian con el ACK y el estado recibido de Comal. La franja inferior
indica cuántas acciones siguen pendientes de confirmación.

Puedes encadenar A, varias B y D sin esperar entre pulsaciones. B marca todo
el renglón y selecciona el siguiente pendiente; D mueve la orden a Listas y
selecciona otra activa. Recall devuelve todos sus productos a pendientes.
Las actualizaciones intermedias conservan las acciones posteriores en cola.
Ante un rechazo, espera agotada o desconexión, se descartan las acciones sin
confirmar y se recupera el estado de Comal antes de permitir nuevos cambios.
El tono de éxito de la placa sigue esperando el ACK del servidor.
Sin órdenes, la pantalla muestra únicamente «Esperando órdenes».

El botón KDS junto al usuario de Comal abre el diálogo Vincular KDS, que lee
hasta nueve ventas pendientes de una jornada abierta. Pulsa Vincular para
seleccionar KDS-BLE. La conexión se conserva al cerrar el diálogo y usar el
POS. Los estados de preparación viven en esa pestaña durante
la demostración y no modifican los estados financieros de las ventas.
Recargar la pestaña SERVER reinicia la preparación.

La sincronización usa partes `SYNC_RESPONSE` identificadas por `sync_id`,
`index` y `total`, con `chunk` de hasta 384 bytes UTF-8. Cada parte espera ACK;
el KDS conserva la lista anterior y aplica la nueva cuando recibe todas las
partes. Se limita el reensamble a 1 MiB y 4096 partes. Una orden grande puede
ocupar varias partes sin superar el límite de 1024 bytes por mensaje.
Las actualizaciones grandes utilizan también esta sincronización completa.

Las órdenes rechazan IDs de producto repetidos. Al aplicar una foto, la
selección de orden y producto corresponde a la vista activa o de listas;
completar una orden grande permite continuar con los productos de la siguiente.
Los mensajes JSON con claves repetidas, incluso escapadas o anidadas, se
descartan antes de procesar sus acciones.

Si una acción recibe ACK pero no su actualización en dos segundos, el KDS
solicita el estado de Comal. Los reintentos no publican objetos antiguos de
la caché y reabrir el diálogo tras perder BLE conserva la preparación de la
misma pestaña. Actualiza y recarga Comal y KDS juntos para usar este formato.

El reensamble vence tras cinco segundos sin un fragmento válido, permitiendo mensajes lentos con progreso continuo. Cada intento dispone de hasta 30 segundos para cola y escritura; sus diez segundos para recibir ACK empiezan al terminar el envío. Se mantienen dos reintentos con el mismo ID.

El KDS no contiene backend ni base de datos. Los LED, el PWM y el
potenciómetro pertenecen al ESP32. No se inventan umbrales de retraso.

Al girar el potenciómetro aparece un indicador de volumen estilo celular en
el lateral derecho, con barra vertical, porcentaje e icono de altavoz. Se
oculta dos segundos después del último cambio y permite seguir usando la
botonera. El porcentaje corresponde al ajuste del buzzer de la placa.

El sketch `esp32_code/kds_bridge/kds_bridge.ino` contiene todo el puente en
un único archivo. Debe volver a cargarse en la placa para enviar
`VOLUME_EVENT` (`BRIDGE` → `KDS`), con `data.level` entero de 0 a 100 y
`data.muted` booleano. El KDS valida esos campos antes de mostrarlos.

## Pantalla y APK

Referencia: [OPPO A53 (CPH2127), pantalla de 6.5 pulgadas, 720 × 1600 píxeles](https://www.oppo.com/es/smartphones/series-a/a53/specs/).
La resolución física no equivale al viewport CSS: depende de la densidad y
configuración de Android. El KDS está diseñado para uso horizontal, sin pantalla táctil. El encabezado,
las tarjetas y la franja de estado ocupan el área disponible sin desplazamiento
manual. La cantidad de órdenes por página y los renglones de detalle se calculan
según el ancho y alto del viewport, considerando las áreas seguras.

El nuevo documento elimina el encoder. Las flechas/Enter se conservan solo
para navegación desde un teclado de computadora durante el desarrollo. Las
teclas 1–9 seleccionan las posiciones 1–9 de toda la vista de órdenes activas
o listas y muestran automáticamente la página correspondiente. Los números de
las tarjetas coinciden con esas teclas aunque solo quepa una tarjeta por página.
Al completar una orden, las restantes se renumeran. B avanza inmediatamente
al siguiente producto pendiente. No hay botones de acciones ni navegación táctil en pantalla.

Se conserva la configuración normal de Next.js para desplegar en Vercel,
sin exportación estática. Para compilar y ejecutar en producción local:

```powershell
npm run build
npm start
```

La compilación genera `.next/`. El destino de despliegue previsto es Vercel;
no se necesita generar ni publicar una carpeta `out/`.
Este repositorio no genera un APK ni incluye un proyecto Android. El
empaquetado para Android queda pendiente.

## Desplegar este repositorio en Vercel

Importa `naptoragcollab/kds-comal` y conserva la raíz del repositorio (`./`):
este repositorio contiene directamente el frontend KDS.

| Ajuste | Valor |
| --- | --- |
| Framework Preset | Next.js |
| Root Directory | `./` |
| Build Command | `npm run build` |
| Output Directory | Automático de Next.js |
| Variables de entorno | No requiere |

Consulta la [configuración de compilación de Vercel](https://vercel.com/docs/builds/configure-a-build).
En la URL HTTPS del despliegue, `/?preview=1` muestra órdenes de ejemplo.
La raíz `/` inicia la conexión BLE real con el ESP32. Comal se ejecuta en
la computadora local y mantiene abierta su pestaña después de vincular
desde el botón KDS junto al usuario.

## Atajos de teclado

Son atajos locales para revisar la interfaz sin ratón ni pantalla táctil.
La botonera física llega mediante KEY_EVENT por BLE. No hay encoder en el
montaje actualizado. El cliente usa los UUID y fragmentos del informe.
Las teclas muestran avisos cuando no hay una orden en la posición elegida
o cuando su estado no permite ejecutar la acción. A inicia la preparación
antes de completar productos con B o completar la orden con D.

| Tecla | Acción |
| --- | --- |
| Flechas derecha/abajo | Navegación auxiliar de desarrollo: siguiente selección |
| Flechas izquierda/arriba | Selección anterior desde teclado de desarrollo |
| Enter | Alternar órdenes/productos desde teclado de desarrollo |
| Escape | Volver a órdenes activas |
| 1–9 | Seleccionar la posición 1–9 de toda la vista actual y mostrar su página |
| A | Iniciar la orden pendiente |
| B | Completar el producto seleccionado durante preparación |
| C | Asignar prioridad |
| D | Completar la orden en preparación |
| * | Abrir órdenes listas; otra pulsación recupera la seleccionada |
| 0 | Abrir/cerrar resumen de productos |
| # | Activar el indicador de silencio |

La selección se destaca en naranja. Las flechas recorren órdenes o productos
y notas según el modo; el cambio de página es automático. En el resumen,
recorren productos agregados. Las acciones A–D, *, 0 y # también llegan desde
la botonera real; no tienen botones equivalentes en la pantalla operativa.

## Código reutilizado

Se copiaron `components/ui/button.tsx`, `components/ui/badge.tsx`, `lib/utils.ts`
y `app/icon.svg` del codebase, además de las configuraciones de TypeScript,
PostCSS y ESLint. Los tokens neutros, acentos naranja y tarjetas siguen su interfaz móvil.
Se cargan Geist, Geist Mono y Varela Round mediante `next/font/google`, como en
el codebase; Next.js obtiene las fuentes durante la compilación y las sirve
con la aplicación. No había pantallas KDS existentes: las
pantallas de ventas dependen del servidor y se tomaron como referencia visual.
Se conserva la licencia Apache 2.0 en `LICENSE`.

## Comprobaciones

```powershell
npm run typecheck
npm run lint
npm run build
```

La última ejecución registrada de la suite adversarial del espacio de trabajo
(`../bluetooth-audit/round3-run.ts`) aprobó 102 pruebas, incluyendo las regresiones
de las auditorías y la integración de ambos transportes con pérdida de partes,
Unicode y órdenes grandes. TypeScript pasó en KDS y Comal, y la
compilación de producción de KDS y Comal terminó correctamente. El KDS está
desplegado en https://kds-red.vercel.app; el botón publicado muestra
Vincular. ESLint mantiene una incidencia previa de `set-state-in-effect`
en la inicialización de la vista de ejemplo.

La selección numérica entre páginas y las acciones visuales en cola se revisan
mediante compilación y TypeScript; no se ejecutó otra ronda de esa suite para
estos cambios. La respuesta visual inmediata no reduce el tiempo del enlace BLE.

El operador confirmó órdenes visibles, volumen desde el potenciómetro y LED
verde en la placa. El teclado respondió en el diagnóstico aislado, pero su
recorrido conectado hasta la acción confirmada en el KDS sigue pendiente.
Al reconectar, carga el puente actualizado y presiona 0: debe alternar el
resumen. El Monitor Serie a 115200 distingue `TECLADO` de `KEY_EVENT`; un
evento encolado no acredita recepción en el navegador. La adaptación completa
al OPPO A53 y la ejecución en un APK/WebView requieren verificación posterior.

Consulta [el flujo conectado y el diagnóstico de circuitería](../readme.md#flujo-2-comal--esp32--kds-por-ble).
