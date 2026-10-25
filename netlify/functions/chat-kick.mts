/**
 * Mensajes del chat de Kick, sin login.
 *
 * Existe porque Kick cerro la puerta que usabamos. Hasta hace poco el chat se
 * leia derecho desde el navegador por Pusher, con una clave publica y un canal
 * anonimo. Kick migro a Centrifugo y el socket nuevo tiene **lista blanca de
 * origenes**: comprobado a mano, el saludo contesta 101 con
 * `Origin: https://kick.com` y 403 con cualquier otro. El navegador pone esa
 * cabecera solo y no se puede tocar desde JS, asi que ninguna pagina que no
 * sea kick.com puede volver a conectarse.
 *
 * Lo que si sigue abierto es el historial: `web.kick.com/api/v1/chat/<id>/history`
 * contesta 200 sin credenciales y trae los ultimos ~18 mensajes con usuario,
 * color, insignias, respuestas y hora. Un servidor puede pedirlo —a los
 * servidores no los limita CORS— asi que la pantalla le pregunta a esto y esto
 * le pregunta a Kick.
 *
 * Lo que se perdio en el camino, y conviene tenerlo escrito: el socket traia
 * ademas los avisos de moderacion (borrados, baneos, chat vaciado) y los subs.
 * El historial **no** los trae. Hoy no hay forma de recuperarlos sin un proceso
 * que mantenga el socket abierto, y las functions de Netlify son efimeras.
 *
 * El id que hace falta es el del **canal** (`80735274`), no el de la sala de
 * chat (`80446367`). Con el de la sala el endpoint contesta 200 con la lista
 * vacia, que es la clase de error que cuesta encontrar; por eso se resuelve
 * aca a partir del nombre y no se confia en el que venga guardado.
 */

const KICK_CHANNELS = 'https://kick.com/api/v2/channels'
const KICK_HISTORY = 'https://web.kick.com/api/v1/chat'

/** El nombre del canal casi nunca cambia de id: se recuerda un rato largo. */
const ID_TTL = 30 * 60 * 1000
const ids = new Map<string, { id: string; at: number }>()

interface KickSender {
  id?: number
  username?: string
  slug?: string
  identity?: { color?: string; badges?: unknown[] }
}

interface KickHistoryMessage {
  id?: string
  content?: string
  type?: string
  created_at?: string
  sender?: KickSender
  /** Viene como **texto** con JSON adentro, no como objeto. */
  metadata?: string | Record<string, any> | null
}

function json(body: unknown, status = 200, maxAgeSeconds = 0): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': maxAgeSeconds ? `public, max-age=${maxAgeSeconds}` : 'no-store',
      'Access-Control-Allow-Origin': '*',
    },
  })
}

/**
 * Nada de disfraces.
 *
 * Va `Accept` y nada mas, igual que `kick.mts`. Parece poco y la tentacion es
 * mandar un User-Agent de navegador, pero **eso es justo lo que lo rompe**:
 * medido contra los dos endpoints, con UA de Chrome Cloudflare contesta 403 y
 * sin el contesta 200. Un UA de navegador sobre una conexion que no es un
 * navegador delata mas que no mandar ninguno.
 */
async function pedir(url: string): Promise<any> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`Kick devolvio ${res.status} en ${url}`)
  return res.json()
}

/** Nombre del canal -> id del canal. */
async function canalId(slug: string): Promise<string> {
  const guardado = ids.get(slug)
  if (guardado && Date.now() - guardado.at < ID_TTL) return guardado.id

  const data = await pedir(`${KICK_CHANNELS}/${encodeURIComponent(slug)}`)
  const id = data?.id
  if (!id) throw new Error(`No encontre el canal "${slug}" en Kick.`)

  ids.set(slug, { id: String(id), at: Date.now() })
  return String(id)
}

/**
 * Deja el mensaje en la forma que espera el navegador.
 *
 * Dos arreglos: `metadata` llega como texto y se parsea aca, para que el
 * cliente no tenga que saberlo; y se recorta todo lo que no se dibuja, que es
 * casi todo (el payload crudo trae niveles, orden de insignias y la imagen de
 * cada una, y son ~15 KB por vuelta cada tres segundos).
 */
function limpiar(m: KickHistoryMessage) {
  let metadata: any = m.metadata
  if (typeof metadata === 'string') {
    try {
      metadata = JSON.parse(metadata)
    } catch {
      metadata = undefined
    }
  }

  const original = metadata?.original_message
  const autor = original?.sender ?? metadata?.original_sender

  return {
    id: m.id,
    content: m.content,
    type: m.type,
    created_at: m.created_at,
    sender: {
      id: m.sender?.id,
      username: m.sender?.username,
      slug: m.sender?.slug,
      identity: {
        color: m.sender?.identity?.color,
        badges: m.sender?.identity?.badges ?? [],
      },
    },
    // Solo si de verdad contesta a algo.
    metadata: original
      ? {
          original_message: { id: original.id, content: original.content },
          original_sender: { id: autor?.id, username: autor?.username },
        }
      : undefined,
  }
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const slug = (url.searchParams.get('channel') ?? '').trim().toLowerCase()

  if (!/^[a-z0-9_-]{1,32}$/.test(slug)) {
    return json({ error: 'Decime de que canal de Kick traer el chat.' }, 400)
  }

  try {
    const id = await canalId(slug)
    const data = await pedir(`${KICK_HISTORY}/${id}/history`)
    const crudos: KickHistoryMessage[] = data?.data?.messages ?? []

    // Kick los manda del mas nuevo al mas viejo; el chat los quiere al reves.
    const messages = crudos
      .filter((m) => m && typeof m.id === 'string')
      .map(limpiar)
      .reverse()

    // Dos segundos: la pantalla pregunta cada tres, asi que varias pestañas
    // abiertas no se multiplican en pedidos a Kick.
    return json({ messages }, 200, 2)
  } catch (e) {
    console.error('[chat-kick]', e)
    return json({ error: 'No se pudo leer el chat de Kick.', messages: [] }, 502)
  }
}

export const config = {
  path: '/api/chat-kick',
}
