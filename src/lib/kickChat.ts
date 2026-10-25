import type { BadgeId, ChatMessage, ChatRemoval, MessageSegment } from '../types'

/**
 * Lector del chat real de Kick.
 *
 * Esto **ya no es un socket**. Hasta octubre de 2026 el chat se leia derecho
 * desde el navegador por Pusher, con la clave publica que Kick traia en su
 * frontend y un canal que aceptaba suscripciones anonimas. Kick migro a
 * Centrifugo y el socket nuevo tiene lista blanca de origenes: el saludo
 * contesta 101 con `Origin: https://kick.com` y 403 con cualquier otro, y esa
 * cabecera la pone el navegador sola. Desde una pagina nuestra no hay vuelta.
 *
 * Lo que quedo abierto es el historial del chat, que contesta sin credenciales
 * y que un servidor si puede pedir. Asi que esto pregunta cada tres segundos a
 * `/api/chat-kick` —ver `netlify/functions/chat-kick.mts`— y va soltando los
 * mensajes que no habia visto antes.
 *
 * **Lo que se perdio**: el socket traia tambien los avisos de moderacion
 * (borrados, baneos, chat vaciado) y los subs. El historial no los trae, asi
 * que `onRemove` y `onNotice` quedaron sin quien los llame. Recuperarlos pide
 * un proceso que sostenga el socket abierto contra Kick, y las functions de
 * Netlify son efimeras.
 *
 * Twitch no comparte nada de esto: sigue por IRC anonimo, en vivo y completo.
 */

const ENDPOINT = '/api/chat-kick'

/** Ritmo normal del sondeo. */
const CADA = 3000

/** Techo de la espera cuando Kick o la function fallan. */
const MAX_ESPERA = 30000
const EMOTE_CDN = 'https://files.kick.com/emotes'

export type KickStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'error'

export interface KickChatHandlers {
  onMessage: (message: ChatMessage) => void
  onStatus: (status: KickStatus, detail?: string) => void
  /**
   * Moderacion.
   *
   * **Hoy no se llama nunca.** Llegaba por el socket de Pusher, que Kick dio
   * de baja; el historial no dice que se borro ni a quien banearon. Se deja
   * declarado porque el dia que haya de donde sacarlo, el resto de la cadena
   * ya esta armada: quien lo recibe sigue sabiendo que hacer.
   */
  onRemove?: (removal: ChatRemoval) => void
  /**
   * Alguien se suscribio o renovo.
   *
   * **Hoy tampoco se llama.** Mismo motivo: el `SubscriptionEvent` viajaba por
   * el socket viejo. Los subs de Twitch siguen saliendo normalmente, asi que
   * la pantalla no queda sin eventos, solo sin los de Kick.
   */
  onNotice?: (message: ChatMessage) => void
}

/** Insignias de Kick traducidas a las que sabemos dibujar. */
export const KICK_BADGE_MAP: Record<string, BadgeId> = {
  broadcaster: 'broadcaster',
  moderator: 'mod',
  vip: 'vip',
  subscriber: 'sub',
  founder: 'sub',
  og: 'sub',
  sub_gifter: 'sub',
  verified: 'staff',
  staff: 'staff',
  trainwreckstv: 'staff',
}

export function kickEmoteUrl(id: string): string {
  return `${EMOTE_CDN}/${id}/fullsize`
}

interface KickBadge {
  type?: string
  /**
   * Para el sub, los meses que lleva suscripto.
   *
   * Kick no manda cual de las insignias del canal corresponde, como hace
   * Twitch con `subscriber/9`: manda los meses y hay que buscar el tramo mas
   * alto que no los pase. Alguien con 7 meses lleva la de 6.
   */
  count?: number
}

interface KickPayload {
  id?: string
  content?: string
  type?: string
  created_at?: string
  sender?: {
    id?: number
    username?: string
    slug?: string
    identity?: {
      color?: string
      badges?: KickBadge[]
    }
  }
  /**
   * Presente sólo cuando el mensaje contesta a otro.
   *
   * Kick manda el original adentro, igual que Twitch, pero en vez de tags va
   * en este objeto y el `type` del mensaje pasa a ser `reply`.
   */
  metadata?: {
    original_message?: { id?: string; content?: string }
    original_sender?: { id?: number; username?: string }
  }
}

/**
 * Parte el contenido en texto y emotes.
 *
 * Kick los deja escritos dentro del propio mensaje como `[emote:123:nombre]`,
 * asi que alcanza con una expresion regular. Mas simple que Twitch, que manda
 * las posiciones por separado.
 */
export function buildKickSegments(content: string): MessageSegment[] {
  const pattern = /\[emote:(\d+):([^\]]*)\]/g
  const segments: MessageSegment[] = []
  let cursor = 0
  let match: RegExpExecArray | null

  while ((match = pattern.exec(content)) !== null) {
    if (match.index > cursor) {
      segments.push({ type: 'text', value: content.slice(cursor, match.index) })
    }
    segments.push({ type: 'emote', url: kickEmoteUrl(match[1]), name: match[2] || 'emote' })
    cursor = match.index + match[0].length
  }

  if (cursor < content.length) segments.push({ type: 'text', value: content.slice(cursor) })
  return segments.length ? segments : [{ type: 'text', value: content }]
}

/** Texto plano, con los emotes reducidos a su nombre. */
function plainText(content: string): string {
  return content.replace(/\[emote:\d+:([^\]]*)\]/g, '$1')
}

function parseBadges(badges: KickBadge[] | undefined): BadgeId[] {
  const out: BadgeId[] = []
  for (const badge of badges ?? []) {
    const mapped = badge.type ? KICK_BADGE_MAP[badge.type] : undefined
    if (mapped && !out.includes(mapped)) out.push(mapped)
  }
  return out
}

/**
 * Insignias crudas, en el mismo formato `tipo/version` que usa Twitch, para
 * que el overlay las resuelva igual. En el sub la version son los meses.
 */
function rawBadges(badges: KickBadge[] | undefined): string[] | undefined {
  const out = (badges ?? [])
    .filter((b) => b.type)
    .map((b) => `${b.type}/${b.count ?? 1}`)
  return out.length ? out : undefined
}

function toMessage(payload: KickPayload): ChatMessage | null {
  const content = payload.content
  if (typeof content !== 'string') return null

  const user = payload.sender?.username?.trim() || payload.sender?.slug || 'usuario'
  const segments = buildKickSegments(content)

  const original = payload.metadata?.original_message
  const autor = payload.metadata?.original_sender?.username?.trim()

  return {
    reply:
      original && autor
        ? { id: original.id, user: autor, text: plainText(original.content ?? '') }
        : undefined,
    id: payload.id || `kick${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    user,
    text: plainText(content),
    // Kick siempre manda un color elegido, sin el "sin color" de Twitch.
    color: payload.sender?.identity?.color || '#53FC18',
    badges: parseBadges(payload.sender?.identity?.badges),
    createdAt: payload.created_at ? Date.parse(payload.created_at) || Date.now() : Date.now(),
    segments: segments.some((s) => s.type === 'emote') ? segments : undefined,
    rawBadges: rawBadges(payload.sender?.identity?.badges),
    platform: 'kick',
    userId: payload.sender?.id ? String(payload.sender.id) : undefined,
  }
}

/**
 * Abre la conexion y devuelve una funcion para cerrarla.
 * Reconecta sola con espera creciente si se cae.
 */
/**
 * Se engancha al chat del canal y devuelve una funcion para soltarlo.
 *
 * Pregunta cada tres segundos en vez de quedarse escuchando un socket, y no
 * es por gusto: Kick migro de Pusher a Centrifugo y el socket nuevo rechaza
 * con 403 a todo origen que no sea kick.com. Como esa cabecera la pone el
 * navegador, desde una pagina nuestra no hay forma de conectarse. El detalle
 * esta en `netlify/functions/chat-kick.mts`, que es quien habla con Kick.
 *
 * Recibe el **nombre** del canal, no el id de la sala: el historial va por id
 * de canal, que es otro numero, y resolverlo es trabajo del servidor.
 *
 * Tres segundos salen de lo que trae el historial, que son los ultimos ~18
 * mensajes: aunque el chat venga movido, en tres segundos no entran dieciocho,
 * asi que no se pierde ninguno. Espaciarlo mas seria arriesgarse a saltear.
 */
export function connectKickChat(channel: string, handlers: KickChatHandlers): () => void {
  const slug = channel.trim().toLowerCase()
  if (!slug) {
    handlers.onStatus('idle')
    return () => {}
  }

  let disposed = false
  let timer: number | null = null
  let fallos = 0

  /**
   * Ids ya mostrados.
   *
   * Cada vuelta trae los ultimos mensajes, no los nuevos, asi que la mayoria
   * ya se vieron. El descarte es por id.
   */
  const vistos = new Set<string>()

  /**
   * La primera vuelta sólo toma nota.
   *
   * Si no, abrir la pantalla escupiria de golpe los dieciocho mensajes
   * anteriores como si acabaran de llegar. El overlay tiene que arrancar
   * vacio, y la pantalla de lectura ya restaura lo suyo del historial propio.
   */
  let primera = true

  const programar = (ms: number) => {
    if (disposed) return
    if (timer !== null) window.clearTimeout(timer)
    timer = window.setTimeout(vuelta, ms)
  }

  const vuelta = async () => {
    if (disposed) return

    try {
      const res = await fetch(`${ENDPOINT}?channel=${encodeURIComponent(slug)}`, {
        cache: 'no-store',
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)

      const data = (await res.json()) as { messages?: KickPayload[]; error?: string }
      if (disposed) return
      if (data.error) throw new Error(data.error)

      if (fallos > 0 || primera) handlers.onStatus('connected')
      fallos = 0

      for (const payload of data.messages ?? []) {
        const id = payload.id
        if (!id || vistos.has(id)) continue
        vistos.add(id)
        if (primera) continue

        const message = toMessage(payload)
        if (message) handlers.onMessage(message)
      }

      primera = false
      podar(vistos)
      programar(CADA)
    } catch (error) {
      if (disposed) return

      fallos += 1
      // Dos tropiezos pueden ser un pedido que se perdio; a partir de ahi es
      // que algo esta mal y conviene que la luz lo diga.
      handlers.onStatus(fallos > 2 ? 'error' : 'reconnecting', String(error))
      programar(Math.min(CADA * 2 ** fallos, MAX_ESPERA))
    }
  }

  handlers.onStatus('connecting')
  void vuelta()

  return () => {
    disposed = true
    if (timer !== null) window.clearTimeout(timer)
  }
}

/**
 * Corta la lista de vistos cuando se hace larga.
 *
 * Un stream de ocho horas junta miles de ids y no hace falta ninguno viejo:
 * con recordar bastante mas que lo que entra en una vuelta alcanza para que
 * nada se repita. Los `Set` conservan el orden de insercion, asi que los
 * primeros son los mas viejos.
 */
function podar(vistos: Set<string>): void {
  if (vistos.size <= 400) return
  for (const id of [...vistos].slice(0, vistos.size - 200)) vistos.delete(id)
}
