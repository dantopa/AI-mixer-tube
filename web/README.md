# Bagracho, la web

Le tirás temas y te arma el enganchado: los escucha, los ordena y los mezcla en el uno, al mismo tempo y con los bajos cambiando de mano. Todo pasa en el navegador. No hay cuenta ni servidor, y la música no sale del aparato.

```
npm install
npm run dev      # la app, en http://localhost:5173
npm test         # lo que no necesita navegador
npm run e2e      # la app de verdad, en Chromium
npm run build    # chequea los tipos y deja el sitio en dist/
npm run format   # Prettier
```

## Cómo está hecha

El set es un **documento**: una lista de temas y, entre cada dos, un enganche. De ahí sale una sola línea de tiempo, y de esa línea de tiempo, el sonido. El mismo motor la toca en vivo, salta, deja probar un enganche y graba el archivo, así que lo que se escucha es siempre lo mismo.

```
página ──── cabina (src/app) ──── fuentes (src/sources)
  │            │      │
  │            │      └── oído (worker): escucha cada tema y anota beats, compases, frases, tono y volumen
  │            └───────── DJ (worker): planea el set y lo mezcla 2 segundos antes de que suene
  └── parlante (AudioWorklet): solo toca lo que ya está mezclado
```

| Carpeta             | Qué hay                                                                                                                                                                                        |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/analysis` | Cómo escucha: la red de beats ([Beat This!](https://github.com/CPJKU/beat_this)), la grilla exacta, las frases, el tono, y quién canta cuándo ([Spleeter](https://github.com/deezer/spleeter)) |
| `src/core/engine`   | Cómo suena: estirado de tempo, ecualizador y limitador. Sin fechas, sin red, sin navegador                                                                                                     |
| `src/core/mix`      | Cómo piensa: dónde pasa de un tema a otro, y en qué orden van                                                                                                                                  |
| `src/platform`      | Lo que depende del navegador: hilos, audio, almacenamiento                                                                                                                                     |
| `src/app`           | La cabina: el estado de la app y todo lo que una persona puede hacer                                                                                                                           |
| `src/ui`            | La interfaz                                                                                                                                                                                    |
| `src/sources`       | De dónde sale la música ([diseño](docs/fuentes-de-audio.md))                                                                                                                                   |
| `plugins`           | Cómo conectar un servidor propio ([guía](plugins/README.md)), y [el pescador](plugins/youtube/README.md)                                                                                       |
| `android`           | La app para Android, con el pescador adentro ([guía](android/README.md))                                                                                                                       |
| `server`            | Un backend opcional para los nombres oficiales de los temas ([guía](server/README.md))                                                                                                         |

`core` no importa nada de las otras carpetas, y la app no conoce ninguna fuente por su nombre: agregar una no toca ni la cabina ni la interfaz.

### Cómo engancha

La idea es que parezca siempre el mismo tema, sin efectos. Lo que la gente sigue es la voz, así que nunca hay dos: mientras canta el que estaba, el nuevo lo acompaña con su banda; cuando deja de cantar suenan las dos bandas juntas; y donde volvería su voz entra, en compás y en frase, la del nuevo. Los bajos cambian de mano en ese mismo uno. Si la banda del que se va toca sola menos de lo que hace falta, esos compases dan otra vuelta: es el único recurso.

Para eso escucha cada tema con una red hecha para separar la voz, y anota quién canta cuándo (`src/core/analysis/voice.ts`). El planificador (`planner.ts`) prueba en papel miles de pares de compases y se queda con el mejor. Cuando dos temas no van juntos ni a la fuerza, uno termina y el otro arranca en el uno.

Mientras suenan dos temas, el ritmo no se mueve: manda el del que ya estaba. El nuevo vuelve de a poco a su velocidad cuando queda solo, en unos 40 segundos, y desde ahí suena copiado muestra por muestra. Hasta un 14 % de diferencia se estira; más que eso es un corte.

### Que no pare

Con música sonando y menos de tres temas por delante, la radio (`src/app/radio.ts`) sale a buscar parecidos al último que eligió la persona. Los trae alguna fuente que sepa; hoy, la única es [el pescador](plugins/youtube/README.md), que trae YouTube Music desde el propio aparato. Lo que elige la persona siempre va antes que lo que trajo la radio, lo que no se pudo mezclar se va sin molestar, y si la fuente no contesta, vuelve a probar cada vez más espaciado. Parecido no quiere decir del mismo ritmo ni del mismo tono, así que de cada tema mira primero 30 segundos (ritmo y tono, unos segundos de trabajo) y devuelve ahí mismo el que no va. Es exigente con los primeros que trae y va aflojando. El mejor de los que no convencen pero se pueden enganchar queda de repuesto hasta que aparece uno mejor: que siempre haya con qué enganchar va antes que la pareja ideal. Mientras escucha un tema ya está bajando el que sigue.

Lo que hizo el DJ queda anotado en el aparato (`src/app/diary.ts`): qué enganchó con qué, a qué velocidad, qué devolvió y por qué. Se copia desde los ajustes, con "Copiar la bitácora del DJ".

Una lista larga no se trae de golpe: se bajan y se escuchan los 8 temas que siguen en un teléfono, 24 en una computadora. Los archivos propios se escuchan todos, porque no gastan datos y conocerlos mejora el orden.

## Lo que se midió

En un servidor de cuatro núcleos, con 36 temas reales (cumbia, reggaetón, house) y con temas sintéticos cuyos beats se conocen.

|                                                               |                                                                     |
| ------------------------------------------------------------- | ------------------------------------------------------------------- |
| Error de la grilla, en temas sintéticos                       | hasta 1,4 ms en los de máquina; unos 5 ms en los tocados a mano     |
| Golpes de un tema contra los del otro, en 10 enganches reales | 0 a 3 ms en 9; el otro no dio una medida clara                      |
| Mezclas con dos voces a la vez más de un segundo, 296 pares   | 6 % (73 % antes de que escuchara las voces)                         |
| La voz del nuevo entra justo en el cambio, los mismos pares   | 72 % (15 % antes)                                                   |
| Dónde hay voz, contra una red diez veces más grande (Demucs)  | 88 % de acuerdo en 18 temas; 90 a 100 % en 5 de 6 de cumbia villera |
| Las dos bandas sonando parejas en cada enganche, 106 pares    | 15 s de mediana (10 antes)                                          |
| Lo que sale del navegador contra el cálculo de referencia     | menos de una diezmilésima de diferencia, enganche incluido          |
| Escuchar un tema de 4 minutos                                 | unos 12 s con cuatro núcleos, 25 s con uno                          |
| Grabar 5:46 a WAV                                             | 8 s                                                                 |
| Memoria de la pestaña, vacía / con música y todo escuchado    | 127 MB / 320 MB (en el pico, escuchando, unos 700)                  |
| Nueve minutos de saltos, cambios y retoques al azar, 14 temas | ningún corte                                                        |

## Publicarla

Está en línea desde el 31 de diciembre de 2026, en Cloudflare, como el Worker `bagracho`: solo los archivos, sin el [backend](server/README.md). Ahí servir archivos es [gratis y sin tope](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/). La primera visita baja unos 19 MB; las que siguen, nada.

Para subir una versión nueva, desde esta carpeta y con la sesión de Cloudflare abierta (`npx wrangler login`):

```
npx vite build && cp server/_headers dist/
npx wrangler deploy --name bagracho --assets dist --compatibility-date 2026-12-01
```

Sin sesión, pero con alguien que pueda llamar a la API de Cloudflare (un asistente con el conector), los pasos están en [`tools/publish.ts`](tools/publish.ts).

Es un sitio estático: `dist/` va a cualquier otro hosting. Conviene que mande dos encabezados, `Cross-Origin-Opener-Policy: same-origin` y `Cross-Origin-Embedder-Policy: credentialless`, salvo en `connect.html`: con ellos escucha con varios núcleos. [`vercel.json`](vercel.json) y [`server/_headers`](server/_headers) ya los traen. En el plan gratis de Vercel, ojo: los 100 GB por mes son para todos los proyectos de la cuenta juntos, y si se pasan la pueden pausar entera.

Se configura al compilar, con variables de entorno. Ninguna es secreta: todo lo que hay en la página lo puede leer cualquiera.

| Variable                                       | Para qué                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------- |
| `VITE_GOOGLE_CLIENT_ID`, `VITE_GOOGLE_API_KEY` | Prender Google Drive                                                    |
| `VITE_AUDIUS_MIX=on`                           | Dejar mezclar lo de Audius, el día que lo confirmen por escrito         |
| `VITE_METADATA_URL`                            | La dirección del backend                                                |
| `VITE_SOURCES="local sampler"`                 | Ofrecer solo esas fuentes, si se publica donde no hay salida a internet |

`public/sampler/songs.json` es la lista de temas de prueba. Sin ese archivo, el botón no aparece.

## Cómo se prueba

`test/fixtures/venue.ts` pone la cabina, el DJ y el parlante de verdad a tocar en Node, con un reloj propio: un minuto de música pasa en un segundo o dos, siempre igual. Ahí está escrito como prueba todo lo que alguna vez se rompió.

`npm test` corre solo las pruebas que tocó el último cambio, y las que venían fallando; `npm run test:all`, todas. `npm run test:pescador` prueba el pescador, que es Python. `npm run e2e` repite lo importante en un navegador, y compara muestra por muestra lo que sale del parlante con lo planeado.

## Qué navegador necesita

Chrome o Edge 120, Safari 17.4 (iPhone con iOS 17.4) o Firefox 124, o más nuevos. Sale de cruzar lo que usa el código con las tablas de MDN; en uno más viejo, la página lo dice en vez de quedarse negra. En Safari escucha con un solo núcleo: no entiende el segundo encabezado de arriba.

## Sin verificar

- **En un teléfono de verdad.** Se probó en Chromium, con pantallas de celular emuladas. Falta ver el calor, la pantalla bloqueada, los auriculares Bluetooth y todo Safari y Firefox.
- **El pescador bajando de YouTube.** A la máquina donde se hizo, YouTube le pide comprobar que no es un robot. Se probó lo demás: buscar, abrir listas y armar la radio contra YouTube Music; bajar, con yt-dlp contra otro servidor; instalar, en un Termux de verdad (pero en una PC); la app de Android, en un teléfono virtual; y todo junto con un YouTube de mentira.
- **De oído.** Las medidas dicen que los enganches caen donde tienen que caer. Que además gusten, lo dice alguien que baila.

## Licencias

El código va con la licencia del repositorio (GPL-3.0). Adentro viajan Beat This! (código y pesos, MIT), ONNX Runtime (MIT), Preact (MIT), Mediabunny (MPL-2.0), LAME (LGPL, para el MP3), la tipografía Archivo, de Omnibus-Type (OFL), y, en los temas de prueba, _Exceso de Cumbia_, de Capitán Ulkoma ([CC BY 4.0](https://archive.org/details/excesodecumbia)).
