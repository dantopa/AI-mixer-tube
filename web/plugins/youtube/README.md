# El pescador

Trae temas de YouTube Music a Bagracho. Es un programita que corre en el mismo aparato donde está abierta la app: la app le pide los temas y él los busca y los baja. No usa tu cuenta y nada pasa por otra computadora.

**Antes de usarlo:** bajar audio va contra los términos de YouTube. Está hecho para uso propio, sin publicar lo que salga, y por eso no viene en la página: lo instala cada uno, en lo suyo. No toca nada que tenga DRM.

¿Por qué no está en la página y listo? Porque YouTube no deja que otra página lea su audio, y a los servidores de internet les pide comprobar que no son robots. Desde tu conexión, no.

## En un teléfono Android

Lo más fácil es [la app de Bagracho](../../android/README.md), que lo trae adentro: se instala, se abre y listo. Lo que sigue es para quien no la tenga, o prefiera una terminal.

1. Instalá [Termux](https://f-droid.org/packages/com.termux/) desde F-Droid: abajo de todo de esa página, «Download APK». El de Google Play es otro y le faltan cosas.
2. Abrilo, pegá esto y esperá un par de minutos (baja unos 60 MB):

   ```sh
   curl -fsSL https://raw.githubusercontent.com/dantopa/AI-mixer-tube/ccr-f6e68cc7-xs37nk/web/plugins/youtube/instalar.sh | bash -s -- DIRECCIÓN-DE-BAGRACHO
   ```

3. Se abre Bagracho con la fuente lista para sumar. Tocá «Ver qué pide», decile que sí al navegador y tocá «Sumarla».

De ahí en más, para prenderlo alcanza con abrir Termux y escribir `bagre`. Si Android lo apaga solo, en los ajustes de batería de Termux poné «Sin restricciones». Y si en Termux aparece «signal 9», prendé en las opciones de desarrollador la que inhabilita las restricciones de procesos secundarios.

En iPhone no se puede: Safari no deja que una página hable con un programa del teléfono.

## En una computadora

Con Python 3.10 o más nuevo, bajá esta carpeta y corré `python3 pescador.py --app DIRECCIÓN-DE-BAGRACHO`. La primera vez instala lo que necesita en `~/.bagracho` y te abre la app. Para borrar todo, borrá esa carpeta.

## Qué se puede hacer

- **Buscar** temas y artistas, en el buscador de siempre.
- **Pegar un link** de un tema, un disco, un artista o una lista pública. Las listas entran enteras.
- **Compartir** desde la app de YouTube Music: con la app de Bagracho, o con la página instalada (en Chrome: menú, «Agregar a la pantalla principal»), aparece entre las opciones de «Compartir».
- **No parar nunca:** cuando quedan pocos temas, Bagracho pide parecidos al último que elegiste. Se apaga en «Que no pare», abajo de la lista.

## Si algo no anda

`bagre prueba` hace todos los pasos, uno por uno, y dice cuál falla. En la app, es el botón «Probar que ande»: se llega manteniendo apretado el ícono, en «El pescador».

- **«YouTube pidió un respiro».** Pasa si bajás mucho de golpe. Esperá un rato, o cambiá de wifi a datos.
- **«YouTube cambió algo».** El pescador se actualiza solo y arranca de nuevo. Para apurarlo: `bagre actualizar`.
- **La app dice que está apagado, y no lo está.** El navegador no tiene permiso para hablar con él: dáselo en los ajustes del sitio, en «Apps en el dispositivo» o «Acceso a la red local».

## Cómo está hecho

- `pescador.py`: un servidor que solo atiende a este aparato (`127.0.0.1:8765`) y solo a quien conoce su clave, que va en la dirección. Busca con [ytmusicapi](https://github.com/sigma67/ytmusicapi) y baja con [yt-dlp](https://github.com/yt-dlp/yt-dlp). Los mantiene al día en una carpeta propia: arma la versión nueva aparte y recién la cambia cuando está completa.
- Para cada tema prueba de la forma más liviana a la más pesada: sin JavaScript, después con (Node, Deno, Bun o QuickJS, lo que haya) y, en la app, con otros dos programas que hacen lo mismo de otra manera. La que anduvo queda primera.
- `plugin.json` y `plugin.js`: [un plugin como cualquier otro](../README.md). Los sirve el mismo pescador, con su dirección ya puesta.
- `instalar.sh`: de Termux recién instalado a andando.

Las pruebas no necesitan nada instalado ni tocan YouTube: `npm run test:pescador`. Las de la app contra el pescador de verdad, con un estanque en lugar de YouTube, están en `test/e2e/pescador.e2e.ts`.
