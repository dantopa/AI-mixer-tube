# Fuentes de audio: diseño

Paso 1 de la tarea, 31 de diciembre de 2026. **Espera tu OK para los pasos 2 a 5.**

Ya hay código en `web/src/sources/`: contrato, errores, modelo de datos y mapeo, con 34 pruebas en verde. Lo escribí antes que este documento, y tendría que haber sido al revés. Si el diseño cambia, cambia con él. Todo lo demás está sin escribir.

"Medido" quiere decir probado en Chromium 159 o contra el servicio real. Lo que no pude comprobar está en la [sección 11](#11-sin-verificar).

## 1. Decisiones tuyas

1. **Google Drive con `drive.file` y el selector de Google.** Recomiendo que sí. La app ve solo los temas que elegís, con un [permiso no sensible](https://developers.google.com/workspace/drive/api/guides/api-specific-auth). El costo: elegís temas, no una carpeta entera. `drive.readonly` es restringido, y Google lo reserva para copias de seguridad, productividad y educación, e informes y seguridad. Una app de DJ no entra. La excepción: si Drive es solo para tu cuenta, un proyecto ["Personal"](https://support.google.com/cloud/answer/15549945) no pide verificación.
2. **Audius: mandar la consulta.** Mezcla prendida en desarrollo y apagada en producción hasta que contesten por escrito ([borrador](#12-borrador-para-audius)). Recomiendo no mezclar, tampoco en desarrollo, lo marcado "All rights reserved" o sin obras derivadas. En una muestra de 374 temas, 153 decían "All rights reserved".
3. **Spotify y TIDAL: afuera del plan.** Tu spec los dejaba para escuchar. Según leo los términos, ni eso: Spotify prohíbe integrar su contenido [con el de otro servicio](https://developer.spotify.com/policy), y TIDAL también, [salvo permiso escrito](https://developer.tidal.com/documentation/guidelines/guidelines-developer-guidelines). El contrato los soporta si algún día hay acuerdo.
4. **Un backend chico en Cloudflare.** Recomiendo que sí. Hoy la app se presenta como "sin servidor", y este hace falta solo para MusicBrainz. Sin él se pierden los nombres oficiales y sus tapas, nada más.
5. **MusicBrainz: uso y contacto.** Es [gratis solo para uso no comercial](https://musicbrainz.org/doc/MusicBrainz_API) y [exige un contacto](https://musicbrainz.org/doc/MusicBrainz_API/Rate_Limiting) en cada pedido. Recomiendo arrancar como no comercial, con una web o un mail del proyecto y no el tuyo personal. ¿Cuál ponemos?
6. **Huella de audio (AcoustID): afuera de la primera versión.** [Desde el 1 de enero de 2027](https://acoustid.org/webservice), cada búsqueda exige una clave personal de quien usa la app. Queda el lugar hecho y apagado.
7. **Archivos propios en Safari y Firefox: copiarlos adentro de la app.** Recomiendo que sí, mostrando cuánto ocupan. Esos navegadores no dejan recordar un archivo entre visitas; [Chrome y Edge sí](https://developer.mozilla.org/en-US/docs/Web/API/Window/showOpenFilePicker#browser_compatibility). En el iPhone conviene además instalar la app, porque Safari [borra lo guardado](https://webkit.org/tracking-prevention/) tras 7 días sin uso.
8. **Plugins que mezclan.** Recomiendo que sí, si el usuario lo permite al instalar, avisado de que los derechos corren por su cuenta.
9. **Internet Archive.** No está en tu lista y no lo evalué. ¿Lo querés como fuente?

## 2. Lo que encontré en el repo

`web/` usa TypeScript estricto, Vite, Preact y Vitest. No agrego nada: `mediabunny`, que ya está, lee las etiquetas y saca el audio de un MP4.

- **El enganche ya existe.** La cabina (`src/app/booth.ts`) le pide los bytes de cada tema a `Shelf.bytes(id, signal)`, sin saber de dónde vienen. Esta capa lo implementa.
- **Esa puerta acepta cualquier `ArrayBuffer`.** Hoy nada impediría que entre una fuente no mezclable. Tiene que pedir un tipo que solo esta capa pueda crear ([sección 6](#6-resolución-y-reproducción)).
- **El análisis se guarda por tema, y tiene que ser por audio.** Dos archivos de la misma grabación pueden empezar con distinto silencio. Al cambiar de fuente, la grilla de beats quedaría corrida y la mezcla se desarma. La cabina además pide cada tema dos veces, para analizarlo y para sonar, y las dos tiene que recibir el mismo audio.
- **No hay reproductor normal.** Todo pasa por los decks.
- **El aislamiento de la página rompe el login de Google.** La app usa `COOP: same-origin` y `COEP: credentialless` para que la red de beats aproveche varios núcleos. Medido con un Google simulado: adentro de la app, el selector no carga y la ventana de login no puede contestar. Con una página puente propia, sin esos encabezados, andan los dos.
- **El almacenamiento del motor descarta en silencio lo que no puede escribir.** Sirve para una caché, no para tus correcciones. El catálogo va a usar su propia base y avisar si falla.

## 3. Modelo de datos

```
fuente ─ conector ─ mapeo ─ catálogo ─ resolución ─┬─ puerta ─ deck
         (los tokens no salen de acá)              └─ reproductor normal
```

| Entidad | Qué guarda |
|---|---|
| `Artist`, `Album`, `Recording` | Id propio, nombres y de dónde salieron, MBID opcional. Un remix es otra `Recording`. |
| `Link` | Un tema de una fuente atado a una grabación: datos originales, método, confianza, si está confirmado y sugerencias. |
| `Measure` | BPM o tonalidad, con origen y confianza. Se guardan todas las opiniones; nuestro análisis manda. |
| `Preference` | La fuente elegida para una canción, un álbum o un artista, y el orden general. |
| `ScanState` | Por dónde iba el escaneo de cada fuente. |

- Un tema que se queda sin fuentes sigue en el catálogo, como no disponible.
- Un re-escaneo actualiza los datos de un `Link`, pero nunca cambia la grabación que elegiste a mano.
- Dos grabaciones no se fusionan solas si alguna tiene una corrección manual.
- De MusicBrainz se usan solo [los datos CC0](https://musicbrainz.org/doc/MusicBrainz_Database): quedan afuera géneros, etiquetas y puntajes.

## 4. Contrato final

Completo en [`contract.ts`](../src/sources/contract.ts). Lo esencial:

```ts
interface SourceConnector {
  readonly id: SourceId
  readonly name: string
  readonly apiVersion: string
  readonly capabilities: {
    search: boolean
    libraryScan: boolean
    pick: boolean
    canMix: boolean // lo pide; lo concede la app
    mixWith: 'any' | 'same-source'
    keep: 'nothing' | 'session' | 'forever'
  }
  status(): ConnectionStatus // ready | disconnected | expired | needs-setup | failed
  connect(signal?: AbortSignal): Promise<ConnectionStatus>
  disconnect(): Promise<void>
  search?(query: TrackQuery, signal?: AbortSignal): Promise<SearchPage>
  scan?(cursor?: string, signal?: AbortSignal): Promise<ScanPage>
  pick?(signal?: AbortSignal): Promise<SourceTrack[]>
  getPlayable(sourceTrackId: string, request: PlayableRequest): Promise<Playable>
  onStatus?(listener: (status: ConnectionStatus) => void): () => void
}

interface PlayableRequest {
  purpose: 'deck' | 'listen'
  signal?: AbortSignal
  onProgress?: (received: number, total?: number) => void
}
```

`Playable` queda como en tu borrador. Los cambios:

| Cambio | Por qué |
|---|---|
| `canCache` pasa a ser `keep` | Audius deja guardar [solo mientras dura la sesión](https://audius.co/documents/ApiTerms.pdf), y un sí o no no puede decirlo. |
| `canMix` es un pedido | Si fuera un permiso, un plugin se lo daría solo. |
| `pick` | Con `drive.file` la app no puede listar tu Drive: elegís vos. |
| `mixBlock` y `credit` en cada tema | Una fuente puede ser mezclable y un tema puntual no. Audius pide atribución en el uso comercial. |
| `getPlayable` recibe el propósito y avisa el avance | El deck necesita el tema entero. Drive lo baja él mismo, porque su token no sale del conector. |
| Búsqueda por páginas | Para traer más resultados sin repetir. |
| Estados `expired` y `needs-setup` | "Tocá para renovar" y "falta una clave" no son "desconectado". |
| `search`, `scan` y `pick` opcionales | Lo que la fuente no tiene, no existe, en vez de tirar error. |
| Errores `timeout` y `broken` | Para lo que no contesta o contesta cualquier cosa. |

## 5. Mapeo

El título se parte en canción y versión. Reconoce, en castellano y en inglés: remix, en vivo, radio edit, extended, instrumental, a cappella, acústico, rebajado o acelerado, demo y cover. **Dos títulos son la misma grabación solo si coinciden las dos mitades.**

| Método | Confianza |
|---|---|
| Corrección manual | Gana siempre |
| MBID en las etiquetas | 0,99 |
| ISRC | 0,97 |
| Huella de audio (apagada) | 0,95 × el puntaje de AcoustID |
| Artista, título y duración | Hasta 0,95 |

Umbrales propuestos, para ajustar con tu biblioteca: **desde 0,85** se asigna; **entre 0,60 y 0,85** queda "sin confirmar", con hasta cinco sugerencias; **por debajo** se crea una entidad local.

Cuando solo hay nombres, la duración pone el techo. Hasta 5 segundos de diferencia se puede asignar; de 5 a 10, o sin duración, queda sin confirmar; con más de 10 es otra grabación.

Si el ISRC apunta al original y el título dice remix, no le cree a ninguno: queda sin confirmar.

## 6. Resolución y reproducción

Función pura, sin red, reloj ni almacenamiento:

```ts
function resolve(input: {
  offers: Offer[] // en qué fuentes está este tema
  sources: SourceState[] // prendida, conectada, mezcla concedida, mixWith
  chosen: { recording?: SourceId; album?: SourceId; artist?: SourceId }
  general: SourceId[] // el orden del usuario
  mode: 'listen' | 'deck'
  neighbours: SourceId[] // fuentes de los temas que se van a superponer con este
}): {
  candidates: { sourceId: SourceId; trackId: string }[] // en orden de intento
  refused: { sourceId: SourceId; reason: Refusal }[]
  decidedBy: 'recording' | 'album' | 'artist' | 'general'
}
```

1. En modo DJ se descarta primero lo que no se puede mezclar: sin permiso, con `mixBlock` o incompatible por `mixWith`. Tienen que aceptar los dos lados. En este motor, "el otro deck" son el tema anterior y el siguiente.
2. Después, lo no disponible: fuente apagada, desconectada o tema borrado.
3. Lo que queda se ordena: canción, álbum, artista, orden general. La fuente elegida va primera, no sola: las demás quedan de respaldo.

La reproducción prueba en ese orden. Si una falla, sigue con la próxima y lo dice: "Sonando desde Drive: Audius no respondió". Si no queda ninguna mezclable, el deck recibe el motivo de cada fuente y la app ofrece escuchar el tema normal.

**Cómo se garantiza que un `canMix: false` no llegue a un deck.** Dos controles en un solo lugar, la función `openForDeck`:

- **En los tipos.** El deck recibe `DeckAudio`, no bytes sueltos. Ese tipo tiene una marca privada: ningún otro archivo puede fabricarlo sin que el compilador proteste.
- **Al ejecutar.** `openForDeck` vuelve a mirar el permiso, el `mixBlock`, los vecinos y que no sea `external-player`, y anota lo que entrega. El deck solo abre lo anotado: forzar el tipo con un `as` compila, pero no suena.

**Direcciones que vencen.** Para un deck se baja el tema entero antes de que suene, así que un vencimiento no corta la música. Al escuchar, se pide otra dirección y se sigue desde el mismo segundo.

**Búsqueda y escaneo.** Todas las fuentes en paralelo, cada una con su límite de tiempo; los resultados aparecen a medida que llegan y una búsqueda nueva cancela la anterior. El escaneo va de fondo y se retoma donde quedó.

## 7. Plugins

1. Al instalar, la app muestra qué pide: capacidades, dominios exactos y si quiere mezclar. La dirección de tu propio servidor se suma a las aprobadas.
2. El código corre en un Worker adentro de un iframe con `sandbox` y una CSP que solo deja conectar con lo aprobado.
3. Habla con la app por `postMessage`, y todo mensaje se valida contra el contrato.
4. Cada llamada tiene límite de tiempo. Si no contesta, se mata y se levanta de nuevo; a la tercera falla seguida queda apagado, con aviso.
5. Las direcciones que devuelve, de audio o de tapas, se revisan contra los mismos dominios. Si no, la app haría por él el pedido que él no puede hacer.
6. Antes de cargar el código, la jaula se prueba con un pedido prohibido. Si pasa, ese navegador no corre plugins.

Tenías razón en que el Worker solo no alcanza. **El iframe solo tampoco.** Medido con los encabezados reales de la app:

| Intento del plugin | En el iframe | En un Worker dentro del iframe |
|---|---|---|
| Ir a un dominio no declarado, directo o por redirección | Bloqueado | Bloqueado |
| Leer cookies, almacenamiento o la página de la app | Bloqueado | Bloqueado |
| WebRTC | **Se escapa** | No existe |
| Navegar a otra dirección llevándose datos | **Se escapa** | No existe |
| Bucle sin fin | **Congela la app mientras dure** | La app sigue |

Lo que esto no evita: que mande a su propio servidor aprobado lo que recibe, como el texto que buscás; que consuma memoria hasta tumbar la pestaña; que mienta en los datos de un tema.

**Servidores en tu casa.** Chrome [pide permiso](https://developer.chrome.com/blog/local-network-access) para que una web llegue a la red local. Medido: con el permiso dado, el plugin enjaulado llega. Los navegadores sin ese permiso bloquean un servidor `http://` desde una página `https://`: ahí el tuyo necesita HTTPS.

El ejemplo Subsonic usa la API que [documenta Navidrome](https://www.navidrome.org/docs/developers/subsonic-api/), que acepta pedidos desde cualquier origen.

## 8. Backend

Una función estándar que recibe un `Request` y devuelve un `Response`: se prueba en Node y no queda atada a un proveedor. Hace una sola cosa, buscar grabaciones en MusicBrainz por ISRC, por nombres o por MBID.

- **Una cola para toda la app,** a un pedido por segundo, con caché persistente. No registra quién buscó qué.
- **Dirección, ritmo y contacto son configuración.** Pasar a una [réplica local](https://github.com/metabrainz/musicbrainz-docker) es cambiar esos valores. Con búsqueda, pide 16 hilos, 16 GB de memoria y 350 GB de disco.
- **Las tapas no pasan por acá.** El navegador las baja directo de [Cover Art Archive](https://musicbrainz.org/doc/Cover_Art_Archive/API).

**Por qué Cloudflare.** Un [Durable Object](https://developers.cloudflare.com/durable-objects/platform/pricing/) da la cola única y la caché en el plan gratis, hasta 100.000 pedidos por día. Además [permite encabezados distintos por página](https://developers.cloudflare.com/workers/static-assets/headers/), que la página puente necesita. Vercel obliga a sumar una base aparte, y Supabase [pausa](https://supabase.com/pricing) los proyectos gratis tras una semana sin uso.

## 9. Riesgos

| Riesgo | Qué hacemos |
|---|---|
| **MusicBrainz desde la nube.** Su límite es por IP, y la del hosting es compartida. Desde este servidor, 55 de 61 pedidos fueron rechazados o se cortaron. | Nada lo espera: se consulta de fondo, se guarda lo que contesta y queda lista la réplica. |
| **Es lento para una biblioteca grande.** Un pedido por segundo entre todos los usuarios son 3.600 temas por hora. | Primero lo que está en pantalla. |
| **Puede tener poca cumbia.** Muestra chica: contestó por 5, encontró 2, ninguna con ISRC. | El catálogo arranca con los datos de cada fuente, y MusicBrainz solo los mejora. |
| **El permiso de Drive vence en plena fiesta,** y renovarlo exige un toque. | Bajar por adelantado los próximos temas y avisar antes. |
| **Safari borra lo guardado.** | Sugerir instalarla, y poder exportar tus correcciones. |
| **Audius dice que no, o no contesta.** | En producción se escucha y no se mezcla. |
| **Las tapas tienen dueño.** El archivo avisa que [se usan por cuenta propia](https://musicbrainz.org/doc/Cover_Art_Archive). | Mostrarlas, sin guardarlas en el servidor. |
| **Chromium no decodifica ALAC.** Sí MP3, WAV, FLAC, M4A con AAC y el audio de un MP4. | Error claro, con el formato por su nombre. |

## 10. Plan de trabajo

El paso 2 va primero, porque es la base. Después, archivos locales, Drive, Audius, plugins y backend se pueden hacer en paralelo.

| Criterio de aceptación | Prueba, en `test/sources/` | Paso |
|---|---|---|
| Tema sin fuentes, no disponible | `catalogue.test.ts` | 2 |
| Canción > álbum > artista > general | `resolve.test.ts`, con todas las combinaciones | 2 |
| Cae la primera y suena la siguiente, con aviso | `playback.test.ts` | 2 |
| Un remix no se mapea al original | `match.test.ts` y `versions.test.ts` | Ya está |
| La corrección manual sobrevive | `catalogue.test.ts`, re-escaneando con datos cambiados | 2 |
| `canMix: false` no llega al deck | `deckGate.test.ts`, un caso por camino, más una prueba de tipos | 2 |
| Plugin colgado o con un dominio no declarado | `plugins.browser.ts`, en Chromium real | 5 |
| Un conector nuevo no toca el core ni la UI | `newConnector.test.ts`, que además busca nombres de fuentes fuera de su conector | 2 |
| Pruebas automáticas | `npx vitest run test/sources` y el script de plugins | Todos |

**Cambios en el resto de la app** (los hace quien lleva el motor): que `Shelf` pida `DeckAudio` y pase las fuentes vecinas; guardar el análisis por audio; mostrar "no se puede mezclar" con su motivo; un reproductor normal mínimo; y dejar la página puente fuera del aislamiento.

**Lo que solo podés hacer vos:** crear el cliente OAuth y la clave de Google, mandar la consulta a Audius, elegir el contacto para MusicBrainz y abrir la cuenta del backend.

## 11. Sin verificar

- **Drive con una cuenta real.** Comprobé que su servidor autoriza pedidos desde un navegador con el token en el encabezado, y probé la página puente con un Google simulado. No bajé ningún archivo: para eso falta un cliente OAuth.
- **Carpetas en Drive.** Que elegir una carpeta con `drive.file` no dé acceso a lo de adentro lo cuentan [otros desarrolladores](https://nango.dev/blog/fix-google-drive-api-404-file-not-found/). No encontré que Google lo diga.
- **Safari y Firefox:** la jaula de plugins y los MP4 con video.
- **Por qué rechazó MusicBrainz.** Puede ser la IP compartida, que estuviera saturado, o que mis pedidos de prueba no llevaban contacto.
- **Chromaprint en el navegador.** La versión con licencia MIT difiere de la de referencia entre 0,6 % y 1,6 % de los bits, en tres temas. No la probé contra AcoustID.
- **Los términos legales** son mi lectura, no la de un abogado.

## 12. Borrador para Audius

Para mandar a api@audius.co, con tus datos:

> **Subject: Does the Open Music License cover real-time DJ mixing?**
>
> Hello. We are building a browser-based DJ app that uses the Audius API for search and streaming. Mixing Audius tracks stays switched off in production until we have your written confirmation on these points:
>
> 1. Does section 1.2 of the Open Music License allow a Music Player to overlap two tracks in real time, with tempo changes, EQ and fades, without saving the result?
> 2. Does the answer change for tracks whose licence field says "All rights reserved", or that carry a licence without derivatives? If so, which values should we exclude?
> 3. May a user record and export such a mix?
> 4. May we keep our own analysis of a track (tempo, key, beat positions) after the session ends? We would not keep the audio.
> 5. What attribution do you require while one track plays, and while two overlap?
>
> Thank you.
