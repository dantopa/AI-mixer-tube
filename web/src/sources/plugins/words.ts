/** Words that go after a name ("NAS: no contestó"), on their own. */
export const sentence = (words: string): string => `${words[0].toUpperCase()}${words.slice(1)}.`

/** Everything this folder tells a person, in one place. */
export const WORDS = {
  // Adding one.
  badAddress: 'Esa dirección no sirve: tiene que empezar con https://',
  notFound: 'No encontré un plugin en esa dirección.',
  codeNotFound: 'Encontré el plugin, pero no su código.',
  unreachable: 'O no existe, o el sitio no deja que otra app lo lea.',
  unreachableAtHome: 'Fijate que el programa esté prendido y que el navegador tenga permiso para hablar con él.',
  notAPlugin: 'En esa dirección no hay un plugin.',
  tooBig: 'Ese plugin es demasiado grande.',
  otherVersion: 'Este plugin es para otra versión de la app.',
  malformed: (field: string) => `El plugin está mal armado: falta «${field}» o no se entiende.`,
  useless: 'Este plugin no busca ni trae temas: no hay nada que hacer con él.',
  badHost: (host: string) => `El plugin pide hablar con «${host}», y no se puede: tiene que ser una dirección exacta y con https.`,
  search: 'buscar temas',
  links: 'abrir links de temas y de listas',
  similar: 'proponer temas parecidos',
  scan: 'traer tu biblioteca entera',
  wake: 'pedirte que abras su app cuando esté apagada',
  forgotten: 'Volvé a cargar la dirección del plugin: ya no la tengo.',
  missing: (label: string) => `Falta completar «${label}».`,
  badServer: (typed: string) => `«${typed}» no sirve como dirección. Tiene que ser algo como https://musica.ejemplo.com`,
  theAppItself: 'Un plugin no puede hablar con la app misma.',
  // Running it.
  noCage: 'Este navegador no puede encerrar bien a un plugin, así que no lo dejo correr.',
  struckOut: 'Falló tres veces seguidas y lo apagué. Conectalo de nuevo para probar otra vez.',
  crashed: 'Algo falló adentro del plugin.',
  // Reaching the server behind it. This one goes after its name, or alone: no capital and no period.
  closed: 'este navegador no deja que la app hable con otros programas de este aparato. Dale permiso en los ajustes del sitio',
  unauthorised: 'No aceptó tus datos. Fijate el usuario y la contraseña.',
  unreached: 'No llegué a tu servidor. Fijate la dirección y que esté prendido.',
  unreachedAtHome: 'No llegué a tu servidor. Fijate que esté prendido, que estés en la misma red y que le hayas dado permiso al navegador.',
  unreachedInsecure: 'No llegué a tu servidor. Usa http, y muchos navegadores no lo permiten desde una página segura: ponelo con https.',
  notWhatIExpected: 'En esa dirección contesta alguien, pero no lo que espero. Fijate que esté bien escrita.',
  tooSlow: 'No contestó a tiempo.',
  asksForABreak: 'Me pidió que espere un rato antes de volver a probar.',
} as const
