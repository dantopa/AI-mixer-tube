# Plugins

Un plugin le enseña a la app a traer música de un lugar nuevo: tu NAS, tu servidor, lo que sea que hable HTTP. Son dos archivos, sin compilar nada:

- `plugin.json`: quién es y qué pide.
- `plugin.js`: el código. Un solo archivo, sin `import`.

Se instala pegando la dirección de `plugin.json`. La app muestra qué pide, la persona decide, y se guarda una copia del código: si después cambiás el archivo, no cambia nada hasta que lo instale de nuevo.

## El más chico posible

```json
{
  "id": "mi-nas",
  "name": "Mi NAS",
  "version": "1.0.0",
  "apiVersion": "1.0",
  "code": "plugin.js",
  "capabilities": { "search": true, "canMix": true },
  "settings": [{ "key": "server", "label": "Dirección del NAS", "address": true, "required": true }]
}
```

```js
/** @type {import('../sdk').Plugin} */
export default {
  async search({ text }, { settings, signal }) {
    const r = await fetch(`${settings.server}/buscar?q=${encodeURIComponent(text)}`, { signal })
    return { tracks: (await r.json()).map((s) => ({ id: s.archivo, title: s.titulo, artists: [s.artista], playable: true })) }
  },
  async getPlayable(id, { settings }) {
    return { kind: 'audio', url: `${settings.server}/${id}`, mimeType: 'audio/mpeg' }
  },
}
```

Todo lo que se puede devolver está en [`sdk/index.d.ts`](sdk/index.d.ts). Tu editor lo usa solo, con la línea `@type` de arriba.

## Las funciones

| Función              | Para qué                                                         | Tiempo                                  |
| -------------------- | ---------------------------------------------------------------- | --------------------------------------- |
| `connect` (opcional) | Probar que los datos sirven, cuando la persona conecta la fuente | 15 s                                    |
| `search`             | Buscar. Va con `"search": true`                                  | 8 s                                     |
| `similar`            | Temas que van bien después de otro. Va con `"similar": true`     | 15 s                                    |
| `scan`               | Traer todo, por páginas. Va con `"libraryScan": true`            | 30 s por página                         |
| `getPlayable`        | El audio de un tema: una dirección, o los bytes                  | 20 s sin novedades, 10 minutos en total |

- **Pasale `signal` a cada `fetch`.** Avisa cuando ya nadie espera la respuesta, y un rato antes de que se acabe el tiempo.
- **Si bajás algo largo, llamá a `progress(recibido, total)`.** Muestra cuánto va y te da más tiempo.
- **Los errores tienen nombre:** `throw fail('unauthorised', 'clave incorrecta')`. Un `fetch` que falla ya se entiende como "sin conexión". Si podés decirle algo más útil a la persona, va en `words`: `fail('offline', 'nadie contesta', { words: 'está apagado: prendelo' })`.
- **Links:** con `"links": true`, lo que llega a `search` puede ser una dirección que pegó la persona. Si es un disco o una lista, devolvé también `list: { name }` y la app ofrece sumarla entera. Un link nunca se le muestra a una fuente que no abre links.
- **Parecidos:** `similar` recibe un tema, tuyo (con `id`) o de otra fuente (solo nombre y artistas). De ahí sale la radio que sigue sola cuando se acaban los temas.
- **No guardes nada en memoria que no puedas rehacer.** Si nadie le pide nada durante un minuto, el plugin se apaga, y arranca de nuevo con el próximo pedido.

## Con quién puede hablar

Solo con las direcciones exactas de `hosts` (siempre https) y con las que la persona escriba en un campo con `"address": true`. No hay comodines. Las redirecciones a otro lado también se bloquean, y las direcciones de audio y de tapas que devolvés tienen que estar en esa misma lista.

Tu servidor tiene que aceptar pedidos de otros sitios (`Access-Control-Allow-Origin`). Si la app está en https y tu servidor en http, casi todos los navegadores lo bloquean.

## Lo que no va a andar

El código corre encerrado, en un Worker, sin origen propio: no ve la página, ni cookies, ni almacenamiento, ni otras fuentes. Tampoco hay `crypto.subtle`. Si se cuelga, se corta y se arranca de nuevo; a la tercera vez seguida queda apagado hasta que la persona lo conecte otra vez.

`canMix` es un pedido: lo decide la persona al instalar. Pedilo solo si los términos de tu fuente dejan mezclar.

## Probarlo y publicarlo

Un plugin también puede ser la puerta a un programa que corre en el mismo aparato: [`youtube/`](youtube) es eso. El navegador le pide permiso a la persona antes de dejar que la app le hable; se la puede traer directo a la pantalla de sumarlo con el link `sumar.html#sumar=` y la dirección del `plugin.json`.

Si ese programa es una app de Android, puede decir con qué dirección se la abre: `"wake": "mi-app://prender"` en el manifiesto. Cuando no contesta, Bagracho ofrece «Prender» en lugar de un error, y sigue desde donde estaba. Vale solo para plugins de este mismo aparato, y se le avisa a la persona antes de sumarlo.

Para probar alcanza con cualquier servidor local que mande CORS, por ejemplo `npx http-server --cors`, y la dirección `http://localhost:8080/plugin.json`. Todo lo que falla sale en la consola del navegador, con el nombre del plugin y el motivo. En Chrome hay que prender el nivel «Detallado».

Para publicarlo, subí los dos archivos a un sitio con https que deje leerlos desde afuera. GitHub Pages sirve.

## Las versiones del contrato

`"apiVersion": "1.0"` sigue andando. Los links, los parecidos y `list` son de la `"1.1"`.

## El ejemplo

[`subsonic/`](subsonic) trae la música de un servidor Subsonic (Navidrome, Gonic, Airsonic). Es un buen punto de partida: conecta, busca, trae la biblioteca entera, muestra tapas y le pide MP3 al servidor cuando el navegador no entiende el original. Tu clave no sale nunca del plugin; lo que viaja es un código hecho con ella, y solo a tu servidor.

Para revisar los tipos de todo: `npx tsc -p plugins`.
