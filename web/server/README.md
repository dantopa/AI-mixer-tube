# Backend

Hace una sola cosa: preguntarle a [MusicBrainz](https://musicbrainz.org) el nombre oficial de un tema, sus autores y sus álbumes. La app anda igual sin él; se pierden los nombres oficiales y sus tapas.

Existe porque MusicBrainz acepta un pedido por segundo y pide saber quién llama. Acá hay una sola cola para toda la gente que use la app, y cada respuesta se guarda (90 días; 14 si no encontró nada). No anota quién buscó qué.

| Archivo                                   | Qué es                                                                                                               |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `api.ts`                                  | Lo que se puede pedir y lo que contesta                                                                              |
| `handler.ts`                              | El backend: recibe un `Request` y devuelve un `Response`. No sabe en qué hosting está                                |
| `musicbrainz.ts`                          | Cómo se le pregunta a MusicBrainz y cómo se lee su respuesta. Solo datos centrales, que son de dominio público (CC0) |
| `queue.ts`, `cache.ts`                    | La cola y la memoria                                                                                                 |
| `worker.ts`, `wrangler.jsonc`, `_headers` | Lo que hace falta para Cloudflare                                                                                    |

## Ponerlo en línea

La app está publicada sin él (ver [Publicarla](../README.md#publicarla)). Para sumarlo hace falta un contacto.

1. **Completá `MB_CONTACT` en `wrangler.jsonc`.** Una web o un mail del proyecto: MusicBrainz escribe ahí si algo anda mal. Mientras esté vacío no se le pregunta nada. El archivo es público, así que no pongas un mail personal.
2. `cd web/server && npx wrangler login`
3. `npx wrangler deploy`. Compila la app y sube todo junto, al mismo Worker: la dirección no cambia.

La API de MusicBrainz es [gratis para uso no comercial](https://musicbrainz.org/doc/MusicBrainz_API). Si la app algún día cobra, hay que hablar con ellos.

## Pasar a una copia propia

Con una [réplica de MusicBrainz](https://github.com/metabrainz/musicbrainz-docker) se cambian dos valores: `MB_BASE`, su dirección, y `MB_RATE`, cuántos pedidos por segundo aguanta.

## Probarlo

`npx vitest run --project unit test/server` prueba todo contra un MusicBrainz de mentira. Para verlo en el motor de Cloudflare, en tu máquina: `npx wrangler dev`, desde esta carpeta.
