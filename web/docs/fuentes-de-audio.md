# Fuentes de audio

Un catálogo único, y conectores que dicen quién tiene cada tema. Construido el 31 de diciembre de 2026: catálogo, resolución, la puerta al deck, archivos propios, Google Drive, Audius, plugins y un backend chico. La app está en línea; el backend, no.

"Medido" quiere decir probado en Chromium 159 o contra el servicio real. Lo que no pude comprobar está en la [sección 10](#10-sin-verificar).

## 1. Lo que solo podés hacer vos

1. **Google Drive.** Hasta que existan las claves, la app lo muestra como "falta configurar". En la [consola de Google Cloud](https://console.cloud.google.com):
   - Prendé la API de Picker y la de Drive.
   - Creá un cliente OAuth de tipo web, con la dirección de la app como origen autorizado.
   - Creá una clave de API. Si la restringís por sitio, sumá también `https://docs.google.com/*`, o el selector dice que la clave no sirve.
   - Compilá con `VITE_GOOGLE_CLIENT_ID` y `VITE_GOOGLE_API_KEY`. Ninguna de las dos es secreta.
2. **Audius.** Mandá la consulta de la [sección 11](#11-borrador-para-audius). En lo que se publica, sus temas se escuchan pero no se mezclan. Cuando contesten que sí por escrito, se compila con `VITE_AUDIUS_MIX=on`.
3. **MusicBrainz.** Poné un contacto del proyecto, no tu mail personal, en [`server/wrangler.jsonc`](../server/wrangler.jsonc). Es gratis solo para uso no comercial.
4. **Sumar el backend a lo publicado.** Los pasos están en [`server/README.md`](../server/README.md). Si te mudás a otro hosting, `connect.html` tiene que salir **sin** los encabezados COOP y COEP que lleva el resto.

## 2. Decisiones que tomé

Son las recomendaciones del diseño. Cualquiera se puede cambiar.

| Tema                | Qué quedó                                                                       | Por qué                                                                                                         |
| ------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Permiso de Drive    | `drive.file` y el selector de Google                                            | La app ve solo los temas que elegís. `drive.readonly` exige una verificación que Google reserva para otros usos |
| Audius sin permiso  | No se mezcla nunca lo marcado "All rights reserved" ni lo que prohíbe derivadas | El autor ya contestó. Son 261 de 465 temas en una muestra                                                       |
| Spotify y TIDAL     | Afuera. El contrato los soporta                                                 | Según leo sus términos, no dejan juntar su música con la de otro servicio, ni para escuchar                     |
| Backend             | Cloudflare, solo para MusicBrainz                                               | Da una cola única y memoria en el plan gratis. La app anda igual sin él                                         |
| Huella de audio     | Apagada, con el lugar hecho                                                     | Desde 2027, AcoustID pide una clave de cada usuario                                                             |
| Safari y Firefox    | Copian tus archivos adentro de la app                                           | No dejan recordar un archivo entre visitas. Chrome y Edge sí                                                    |
| Plugins que mezclan | Sí, si lo permitís al instalar                                                  | Los derechos corren por cuenta de quien lo instala                                                              |
| YouTube Music       | Afuera de la página. Lo trae un programa que cada uno corre en su aparato       | Va contra sus términos, así que queda en manos de quien lo usa. Además, a un servidor no le da audio            |

## 3. Cómo está hecho

```
fuente ─ conector ─ mapeo ─ catálogo ─ resolución ─┬─ puerta ─ deck
         (los tokens no salen de acá)              └─ reproductor normal
```

La app habla con una sola interfaz, [`src/app/library.ts`](../src/app/library.ts), y no conoce ninguna fuente. La lista de cuáles existen está en un solo lugar, [`src/sources/index.ts`](../src/sources/index.ts).

| Carpeta de `src/sources`   | Qué hace                                                       |
| -------------------------- | -------------------------------------------------------------- |
| `contract.ts`, `errors.ts` | Lo que tiene que cumplir un conector, y cómo falla             |
| `mapping/`                 | Qué grabación es cada tema: versiones, nombres, códigos        |
| `catalogue/`               | El catálogo, los escaneos y las tapas                          |
| `resolve/`                 | De dónde se toca cada tema, y la puerta al deck                |
| `connectors/`              | Una carpeta por fuente. Todo lo propio de cada una vive ahí    |
| `media/`                   | Lee etiquetas y saca el audio de un video                      |
| `storage/`                 | La base, los archivos guardados y lo que se guarda por un rato |
| `metadata/`                | Pide los nombres oficiales, de fondo                           |
| `plugins/`                 | La jaula donde corren los plugins                              |

**Qué guarda el catálogo.** Artistas, álbumes y grabaciones, con id propio y MBID opcional. Cada tema de una fuente queda atado a una grabación, con el método y la confianza. BPM y tonalidad van aparte, con su origen: lo que mide la app le gana a lo que dice la fuente.

- Un tema sin fuentes sigue en el catálogo, como no disponible.
- Lo que solo apareció en una búsqueda no se guarda hasta que lo usás.
- Si algo tuyo no se pudo guardar, la app lo dice.

## 4. El contrato

Completo y comentado en [`contract.ts`](../src/sources/contract.ts). Los cambios sobre tu borrador:

| Cambio                                                            | Por qué                                                                                                         |
| ----------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `canCache` pasa a ser `keep: 'nothing' \| 'session' \| 'forever'` | Audius deja guardar [solo mientras dura la sesión](https://audius.co/documents/ApiTerms.pdf)                    |
| `canMix` es un pedido                                             | Si fuera un permiso, un plugin se lo daría solo. Lo concede la app                                              |
| `pick` y `take`                                                   | Elegir en el selector de la fuente, y recibir archivos arrastrados. Devuelven también lo que no entró y por qué |
| `mixBlock`, `versionNote` y `credit` en cada tema                 | Un tema puntual puede no ser mezclable, ser un remix sin que el título lo diga, o pedir que se nombre al autor  |
| `getPlayable` recibe el propósito y avisa el avance               | El deck necesita el tema entero. Drive lo baja él mismo, porque su token no sale del conector                   |
| `holds`                                                           | "Este lo puedo dar ya, aunque no haya conexión"                                                                 |
| Estados `expired` y `needs-setup`, errores `timeout` y `broken`   | "Tocá para renovar" y "falta una clave" no son "desconectado"                                                   |
| `search`, `scan` y `pick` opcionales, búsqueda por páginas        | Lo que una fuente no tiene, no existe                                                                           |
| `links` y `list` (1.1)                                            | Pegar el link de una lista y sumarla entera. Un link no se le muestra a una fuente que no abre links            |
| `similar` (1.1)                                                   | Dado un tema, propio o de otra fuente, los que van bien después. De ahí sale la radio                           |

## 5. El mapeo

El título se parte en canción y versión, en castellano y en inglés: remix, en vivo, radio edit, extended, instrumental, a cappella, acústico, rebajado o acelerado, demo y cover. **Dos títulos son la misma grabación solo si coinciden las dos mitades.**

| Método                     | Confianza                     |
| -------------------------- | ----------------------------- |
| Corrección manual          | Gana siempre                  |
| MBID en las etiquetas      | 0,99                          |
| ISRC                       | 0,97                          |
| Huella de audio (apagada)  | 0,95 × el puntaje de AcoustID |
| Artista, título y duración | Hasta 0,95                    |

Desde 0,85 se asigna. Entre 0,60 y 0,85 queda sin confirmar, con hasta cinco sugerencias. Por debajo se crea una entidad local. Con más de 10 segundos de diferencia es otra grabación. Si el ISRC apunta al original y el título dice remix, no le cree a ninguno y pregunta.

Los umbrales son propuestos: falta probarlos con tu biblioteca.

## 6. De dónde se toca

`resolve()` es una función pura. Primero descarta lo que no se puede mezclar, en modo DJ: sin permiso, con licencia que lo prohíbe, o que no se lleva con el tema de al lado. Después lo que no está disponible. Lo que queda se ordena: canción, álbum, artista, orden general. La fuente elegida va primera, no sola.

- **Si una falla, sigue con la próxima** y avisa: "Sonando desde Drive. Audius: no contestó." Antes de rendirse prueba una vez más con una dirección nueva, por si la anterior venció.
- **Si ninguna puede,** dice el motivo de cada una y si al menos se puede escuchar.
- **Los mismos bytes.** Cada archivo se nombra por su contenido. Lo que la app escuchó en un archivo no sirve para otro de la misma canción, que puede empezar con otro silencio. Por eso el deck puede pedir exactamente el mismo.
- **Un tema se baja una sola vez.** Se guarda lo que cada fuente permite: hasta 250 MB mientras la página está abierta y hasta 1,5 GB en el disco. Los más viejos salen primero.

**Cómo se garantiza que un `canMix: false` no llegue a un deck.** El deck solo acepta un `DeckAudio`, y solo lo fabrica [`gate.ts`](../src/sources/resolve/gate.ts), que vuelve a revisar el permiso con los bytes ya en la mano. Un objeto falso no compila. Si alguien fuerza el tipo, tampoco suena: los bytes no están en el objeto, y la puerta los entrega una sola vez y solo para los que ella hizo.

## 7. Las fuentes

|         | Este aparato                    | Google Drive       | Audius                           |
| ------- | ------------------------------- | ------------------ | -------------------------------- |
| Buscar  | En el catálogo                  | En el catálogo     | Sí                               |
| Elegir  | Diálogo del sistema o arrastrar | Selector de Google | No hace falta                    |
| Mezclar | Sí                              | Sí                 | Con permiso, y según la licencia |
| Guardar | El archivo original o una copia | En el disco        | Mientras la página está abierta  |

**Este aparato.** MP3, WAV, FLAC, M4A, Ogg y el audio de MP4, según lo que entienda el navegador. Si no lo entiende, lo dice por su nombre: "este navegador no entiende WMA". Las etiquetas dan título, artista, álbum, tapa, ISRC, MBID, BPM y tonalidad. En Chrome, al volver otro día, el navegador pide permiso de nuevo: un toque alcanza para todos.

**Google Drive.** La página de la app está aislada para que la red de beats use varios núcleos, y una página aislada no puede hablar con la ventana de Google. Lo resuelve una página puente propia, `connect.html`. El permiso dura una hora y vive solo en la memoria del conector. Lo que ya se bajó sigue sonando aunque venza.

**Audius.** API oficial, sin cuenta. Cada tema lleva a quién nombrar.

**Cumbia espacial.** Cuatro temas de Capitán Ulkoma con licencia CC BY 4.0, para probar la app sin tener música a mano. La lista es un archivo, [`public/sampler/songs.json`](../public/sampler/songs.json): quien publica la app decide qué lleva. Se bajan de Internet Archive.

**Tus servidores.** Cualquiera puede escribir un plugin: la guía está en [`plugins/README.md`](../plugins/README.md), con un ejemplo para Navidrome y compañía. Corre encerrado en un Worker adentro de un iframe, y solo puede hablar con las direcciones que aprobaste. Un iframe solo no alcanza: medido, se escapa por WebRTC y navegando.

**YouTube Music.** No es una fuente de la app: es un plugin que se instala aparte, [el pescador](../plugins/youtube/README.md), que también viene adentro de [la app para Android](../android/README.md). Bagracho solo sabe que hay algo en este aparato que busca, abre links y conoce parecidos.

## 8. Criterios de aceptación

| Criterio                                   | Prueba                                                                          |
| ------------------------------------------ | ------------------------------------------------------------------------------- |
| Tema sin fuentes, no disponible            | `catalogue.test.ts`                                                             |
| Canción > álbum > artista > general        | `resolve.test.ts` (las 64 combinaciones) y `playback.test.ts`                   |
| Cae la primera, suena la siguiente y avisa | `playback.test.ts`                                                              |
| Un remix no se mapea al original           | `match.test.ts`, `versions.test.ts`, `catalogue.test.ts`                        |
| La corrección manual sobrevive             | `catalogue.test.ts`: re-escaneo, datos cambiados y reinicio                     |
| `canMix: false` no llega al deck           | `deckGate.test.ts`: diez caminos, incluidos los tipos                           |
| Plugin colgado o con dominio no declarado  | `plugins.test.ts` y `plugins.e2e.ts`                                            |
| Un conector nuevo no toca el core ni la UI | `newConnector.test.ts`, que además busca fuentes nombradas fuera de su conector |

Además están los escaneos que se retoman, la búsqueda progresiva, cada conector, y que el token de Google no aparezca en ningún lado: ni guardado, ni en la consola, ni en una dirección.

```
npx vitest run --project unit test/sources
npx vitest run --project e2e test/e2e/sources.e2e.ts
```

## 9. Medido contra los servicios reales

- **Audius, desde la página de la app:** 25 resultados en medio segundo, 14 mezclables. Un tema bajado entero, abierto por la puerta y decodificado; la segunda vez salió de la memoria. La API nombra un nodo para cada tapa, y uno de cada diez no contestaba, así que las tapas se piden al servidor central de Audius, que contestó 50 de 50.
- **Internet Archive:** los temas de prueba se bajan desde la página de la app y se decodifican.
- **Google:** la página puente carga las dos bibliotecas reales, todo lo que usa de ellas existe, y el botón abre la ventana de Google. No bajé ningún archivo.
- **MusicBrainz:** desde un servidor en la nube rechazó o cortó 55 de 61 pedidos, así que nada lo espera.

## 10. Sin verificar

- **Drive con una cuenta real:** falta el cliente OAuth. Está probado de punta a punta con un Google simulado.
- **Safari, Firefox y un celular de verdad.** Las copias, el diálogo de archivos y la página puente están probados en Chromium. En el iPhone conviene instalar la app, porque Safari borra lo guardado tras 7 días sin uso.
- **Una biblioteca grande de verdad.** 6000 temas inventados se mapean en unos dos segundos.
- **Temas larguísimos.** Audius tiene sets de una hora: 145 MB, y más de 1 GB ya decodificados. Esta capa no pone un límite.
- **Los términos legales** son mi lectura, no la de un abogado.

## 11. Borrador para Audius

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
