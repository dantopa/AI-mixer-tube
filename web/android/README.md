# Bagracho para Android

Una app chica que hace dos cosas: abre Bagracho a pantalla completa, sin nada del navegador alrededor, y lleva adentro a [el pescador](../plugins/youtube/README.md), que trae los temas de YouTube Music. Sin terminal y sin escribir nada: se instala, se abre y listo.

La primera vez Bagracho pregunta si querés sumar la fuente, y el navegador, si dejás que hable con otra app del teléfono. Después, tocar el ícono alcanza.

- **Compartir** un tema, un disco o una lista desde YouTube Music: «Sumar a Bagracho».
- **Mantener apretado el ícono**, «El pescador»: cómo está, qué fue haciendo, un botón para probar cada paso y otro para mandar lo que anotó.

## Cómo está hecha

```
EntryActivity      el ícono: despierta al pescador y abre la página (Trusted Web Activity, la biblioteca de Google)
FishermanActivity  la bienvenida de la primera vez y, después, su pantalla
FishermanService   lo mantiene despierto con la pantalla apagada
WakeActivity       lo despierta cuando se lo pide la página, con el botón «Prender»
Fisherman.kt       el lado Kotlin de adentro.py
Nets.kt            otras dos formas de encontrar un tema, para cuando yt-dlp no puede
adentro.py         el lado Python: el pescador es el mismo archivo que corre en una computadora (../plugins/youtube)
```

- **Python adentro**, con [Chaquopy](https://chaquo.com/chaquopy/). yt-dlp, su resolvedor y ytmusicapi vienen con la app y se renuevan solos desde PyPI, sin instalar otra versión: los nuevos se arman aparte, se prueba que carguen y recién ahí reemplazan a los otros, entre un tema y el siguiente. Si no cargan, quedan los de antes.
- **QuickJS**, para los acertijos en JavaScript que YouTube pone a veces. Android solo deja correr programas que vengan con la app y se llamen como una biblioteca: por eso `libqjs.so`.
- **Cuatro redes.** Cada tema se busca primero de la forma más liviana, que no corre JavaScript, y si YouTube la cierra, por la que sigue. La que anduvo queda primera.
- **La página es la publicada**, no una copia: se actualiza sola. Lo que la une a la app es `public/.well-known/assetlinks.json`, que nombra la llave con la que va firmada.

## Compilarla

Hacen falta el SDK de Android, un JDK 17 o más nuevo y Python 3.13. En `local.properties`, que no va al repositorio:

```properties
sdk.dir=/donde/esté/el/sdk
bagracho.page=https://la-dirección-de-bagracho
bagracho.password=la contraseña de signing.p12
```

```sh
./gradlew assembleRelease            # app/build/outputs/apk/release/app-release.apk, para el teléfono
./gradlew assembleDebug -Pabi=x86_64 # para un emulador
```

Sin la contraseña compila igual, firmada con la llave de pruebas de esa máquina: no se instala encima de la otra, y la página se ve con la barra del navegador.

Las pruebas de la parte de Python corren en cualquier computadora, sin Android: `npm run test:pescador`, desde `web/`.
