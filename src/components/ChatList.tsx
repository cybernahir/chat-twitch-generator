import { memo } from 'react'
import { BadgeRow } from './Badge'
import { PLATFORMS, platformLogo } from './ChatOverlay'
import { FilaEncuesta } from './Poll'
import type { ChatMessage, Deletion, MessageSegment, Notice } from '../types'

/**
 * La lista de mensajes de la pantalla de lectura.
 *
 * Vive aparte de la página para poder dibujarla con mensajes de prueba, que es
 * la única forma de mirar cómo queda una respuesta o un nombre larguísimo sin
 * depender de que alguien lo escriba en un chat de verdad.
 */

/**
 * Aclara los colores muy oscuros.
 *
 * Twitch reparte colores fijos y algunos —el azul puro, el bordó— sobre fondo
 * oscuro quedan ilegibles. En el overlay da igual porque el fondo es la escena,
 * pero acá el fondo es oscuro siempre y el nombre tiene que leerse.
 */
export function readableColor(hex: string): string {
  const clean = hex.replace('#', '')
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean
  const n = parseInt(full || 'ffffff', 16)
  if (!Number.isFinite(n)) return '#FFFFFF'

  const r = ((n >> 16) & 255) / 255
  const g = ((n >> 8) & 255) / 255
  const b = (n & 255) / 255

  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const l = (max + min) / 2
  if (l >= 0.55) return hex

  // Mismo tono y saturación, más luminosidad: el color sigue siendo el suyo.
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let h = 0
  if (d !== 0) {
    if (max === r) h = ((g - b) / d) % 6
    else if (max === g) h = (b - r) / d + 2
    else h = (r - g) / d + 4
  }
  h = Math.round(h * 60)
  if (h < 0) h += 360

  return `hsl(${h}, ${Math.round(Math.max(s, 0.45) * 100)}%, 68%)`
}

/**
 * La hora de cada mensaje, siempre la de Argentina.
 *
 * La zona va fija y no se toma del reloj de la máquina a propósito: el chat se
 * lee acá, así que un navegador que quedó configurado en otra zona —una laptop
 * en UTC, alguien mirando de viaje— tiene que seguir mostrando la hora de acá y
 * no la suya. Argentina no mueve el reloj en verano desde 2009, así que UTC−3
 * vale todo el año; se nombra la zona en vez de restar tres horas a mano para
 * que, si algún día volviera el horario de verano, lo arregle el navegador.
 *
 * Los dos formatos se arman una sola vez: crear un `Intl.DateTimeFormat` por
 * mensaje se nota con la lista llena, que son hasta mil filas.
 */
const ZONA = 'America/Argentina/Buenos_Aires'

/* `hourCycle` y no `hour12: false`: con el segundo hay motores que pasada la
   medianoche escriben "24:05" en vez de "00:05". */
const HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

/** Para el `title`: el historial puede cruzar la medianoche, y "23:58" solo no dice qué día. */
const FECHA_Y_HORA = new Intl.DateTimeFormat('es-AR', {
  timeZone: ZONA,
  dateStyle: 'short',
  timeStyle: 'medium',
  hourCycle: 'h23',
})

/**
 * La hora, al principio del renglón.
 *
 * Hora y minutos nada más: los segundos ensucian la columna y para ubicar un
 * mensaje no hacen falta. Quedan en el `title`, con la fecha al lado.
 *
 * Sin marca de tiempo no se dibuja nada. Los mensajes reales siempre la traen
 * —Twitch la manda en `tmi-sent-ts` y Kick en `created_at`— pero los de prueba
 * con los que se mira esta lista pueden venir en cero, y "21:00" del 69 sería
 * peor que no mostrar nada.
 */
function Hora({ at }: { at: number }) {
  if (!Number.isFinite(at) || at <= 0) return null

  return (
    <time className="cr-hora" dateTime={new Date(at).toISOString()} title={FECHA_Y_HORA.format(at)}>
      {HORA.format(at)}
    </time>
  )
}

/**
 * El cartelito de un mensaje moderado.
 *
 * El nombre del moderador casi nunca está: Twitch **no** dice quién borró un
 * mensaje por la conexión anónima (haría falta EventSub con un token de
 * moderador, que esta pantalla pública no puede llevar). Kick sí lo manda en
 * los baneos. Por eso el texto se arma con lo que haya.
 */
function avisoDeBorrado({ by, scope }: Deletion): string {
  const quien = by ? ` por ${by}` : ''
  if (scope === 'all') return 'Chat vaciado'
  if (scope === 'user') return `Usuario expulsado${quien}`
  return `Mensaje borrado${quien}`
}

/**
 * La línea de un aviso de suscripción.
 *
 * La racha va aparte y resaltada porque es lo que la persona *eligió* mostrar:
 * si está, es que quiso que se viera. Los meses acumulados son el contexto.
 */
/** Qué dice la pastilla de cada evento. Es lo que se lee primero. */
function textoChip(notice: Notice): string {
  switch (notice.kind) {
    case 'watch-streak':
      return `Racha de ${notice.streams} ${notice.streams === 1 ? 'stream' : 'streams'}`
    case 'cheer':
      return `${notice.bits.toLocaleString('es-AR')} ${notice.bits === 1 ? 'bit' : 'bits'}`
    case 'raid':
      return 'Raid'
    case 'resub':
      return 'Renovación'
    default:
      return 'Sub nuevo'
  }
}

/**
 * Los datos sueltos de un sub o una raid, en la línea del nombre.
 *
 * El verbo ("renovó su sub", "trajo") se fue a la pastilla, así que acá sólo
 * quedan los números. Si no, la fila decía dos veces lo mismo.
 */
function Datos({ notice }: { notice: Extract<Notice, { kind: 'sub' | 'resub' | 'raid' }> }) {
  if (notice.kind === 'raid') {
    if (notice.viewers === undefined) return null
    return (
      <span className="cr-notice-text">
        <span className="cr-notice-raid">
          {notice.viewers} {notice.viewers === 1 ? 'persona' : 'personas'}
        </span>
      </span>
    )
  }

  const meses = notice.months
  return (
    <span className="cr-notice-text">
      {meses !== undefined && meses > 1 && <span className="cr-notice-dato">{meses} meses</span>}
      {notice.streak !== undefined && (
        <span className="cr-notice-racha">
          {notice.streak} {notice.streak === 1 ? 'mes seguido' : 'meses seguidos'}
        </span>
      )}
    </span>
  )
}

/** Un mensaje partido en texto y emotes, también cuando no trae ninguno. */
function partes(m: ChatMessage): MessageSegment[] {
  const crudas: MessageSegment[] = m.segments ?? [{ type: 'text', value: m.text }]
  return m.notice?.kind === 'cheer' ? sinTokensDeBits(crudas, m.notice.bits) : crudas
}

/**
 * Saca los tokens de bits del texto de un cheer.
 *
 * Twitch manda el monto escrito adentro del mensaje (`Cheer15 ruidos de poto`)
 * y lo reemplaza por una animación en su propio cliente. Acá no tenemos esas
 * imágenes y el tag `emotes` no los marca —verificado con un cheer real—, así
 * que si no se sacan se leen como ruido.
 *
 * Los nombres de los cheermotes cambian por canal, así que no se pueden listar:
 * lo confiable es la cuenta. Se sacan las palabras terminadas en número que
 * **sumen justo** los bits declarados, y si ninguna combinación da, no se toca
 * nada. Así "jugá al GTA5 Cheer15" pierde el "Cheer15" y conserva el "GTA5".
 *
 * Se mira el mensaje entero y no cada tramo de texto por separado: los emotes
 * lo parten en varios, y la cuenta es una sola.
 */
export function sinTokensDeBits(segmentos: MessageSegment[], bits: number): MessageSegment[] {
  // El paréntesis del split deja los espacios en la lista: las palabras quedan
  // en las posiciones pares y al volver a unir no se pierde ninguno.
  const tramos = segmentos.map((s) => (s.type === 'text' ? s.value.split(/(\s+)/) : []))

  // Por cada suma alcanzable, la última palabra usada y cómo se llegó a ella.
  type Paso = { tramo: number; palabra: number; previo: Paso | null }
  const sumas = new Map<number, Paso | null>([[0, null]])

  tramos.forEach((palabras, tramo) => {
    palabras.forEach((valor, palabra) => {
      const monto = Number(/^[A-Za-z0-9]*[A-Za-z](\d+)$/.exec(valor)?.[1] ?? 0)
      if (monto <= 0 || monto > bits) return
      for (const [suma, previo] of [...sumas]) {
        const total = suma + monto
        if (total <= bits && !sumas.has(total)) sumas.set(total, { tramo, palabra, previo })
      }
    })
  })

  for (let paso = sumas.get(bits) ?? null; paso; paso = paso.previo) {
    tramos[paso.tramo][paso.palabra] = ''
  }

  // Los espacios pegados a un emote se conservan: son los que lo separan del
  // texto. Sólo se recortan los de las puntas del mensaje.
  const ultimo = segmentos.length - 1
  return segmentos
    .map((s, i): MessageSegment => {
      if (s.type !== 'text') return s
      let value = tramos[i].join('').replace(/\s{2,}/g, ' ')
      if (i === 0) value = value.trimStart()
      if (i === ultimo) value = value.trimEnd()
      return { type: 'text', value }
    })
    .filter((s) => s.type !== 'text' || s.value !== '')
}

/**
 * ¿Queda algo escrito para mostrar al lado del nombre?
 *
 * En los subs y las raids no hay mensaje. En un cheer puede no quedar nada
 * después de sacarle los tokens de bits, que es el caso de quien dona sin
 * escribir.
 */
function textoVisible(m: ChatMessage): boolean {
  if (m.notice?.kind === 'cheer') return partes(m).some((s) => s.type === 'emote' || s.value.trim())
  return !m.notice || m.notice.kind === 'watch-streak'
}

/** El cuerpo de un mensaje, con sus emotes si los trae. */
function Body({ message }: { message: ChatMessage }) {
  return (
    <>
      {partes(message).map((seg, i) =>
        seg.type === 'emote' ? (
          <img key={i} className="cr-emote" src={seg.url} alt={seg.name} title={seg.name} />
        ) : (
          <span key={i}>{seg.value}</span>
        ),
      )}
    </>
  )
}

/**
 * El login entre paréntesis, como lo muestra Twitch: `エリスブ (ellistzen)`.
 *
 * Viene sólo cuando el nombre visible está en otro alfabeto. El espacio va
 * adentro para que el renglón pueda cortar ahí si la ventana es angosta.
 */
function Login({ login }: { login?: string }) {
  return login ? <span className="cr-login"> ({login})</span> : null
}

interface RowProps {
  message: ChatMessage
  badgeImages?: Record<string, string>
  size: number
  showPlatform?: boolean
}

/**
 * Una fila del chat, memoizada.
 *
 * El `memo` no es de adorno: sin él, cada mensaje que entra vuelve a dibujar
 * los 300 que ya estaban. Medido, eso costaba 33 ms por mensaje con la lista
 * llena, y un chat movido deja de ir fluido. Los mensajes no se modifican una
 * vez creados —moderar uno arma un objeto nuevo— así que comparar por
 * referencia alcanza y el mensaje nuevo es lo único que se dibuja.
 */
const MessageRow = memo(function MessageRow({
  message: m,
  badgeImages,
  size,
  showPlatform,
}: RowProps) {
  const plataforma = m.platform && showPlatform ? PLATFORMS[m.platform] : null

  // Una encuesta no tiene autor, así que no entra en el renglón común —que
  // arranca sí o sí con un nombre— y se dibuja aparte.
  if (m.notice?.kind === 'poll') {
    return <FilaEncuesta poll={m.notice.poll} hora={<Hora at={m.createdAt} />} />
  }

  return (
    <article
      className={[
        'cr-msg',
        plataforma ? `is-${m.platform}` : '',
        m.deleted ? 'is-deleted' : '',
        m.notice || m.firstMessage ? 'is-evento' : '',
        m.notice ? 'is-notice' : '',
        m.notice && 'streak' in m.notice && m.notice.streak !== undefined ? 'is-streak' : '',
        m.notice?.kind === 'watch-streak' ? 'is-watch-streak' : '',
        m.firstMessage ? 'is-first' : '',
        m.notice?.kind === 'raid' ? 'is-raid' : '',
        m.notice?.kind === 'cheer' ? 'is-cheer' : '',
        // Sin nada que decir al lado del nombre, los dos puntos sobran. En un
        // cheer hay que mirar el texto ya limpio: "Cheer1" a secas queda vacío.
        !textoVisible(m) ? 'sin-texto' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* La pastilla encabeza la fila, incluso arriba de la cita de una
          respuesta: la cita dice a qué contesta, la pastilla dice qué pasó.
          Todos los eventos la llevan, así los cuatro se leen igual de rápido. */}
      {m.notice && <span className="cr-evento-chip">{textoChip(m.notice)}</span>}
      {m.firstMessage && <span className="cr-evento-chip">Primer mensaje en el canal</span>}

      {/* El mensaje al que contesta, en chico: se entiende la conversación sin
          tener que ir a buscar el original, que puede haber quedado muy arriba
          o directamente fuera del historial. */}
      {m.reply && (
        <p className="cr-reply">
          <span className="cr-reply-user">
            {m.reply.user}
            <Login login={m.reply.login} />
          </span>
          <span className="cr-reply-text">{m.reply.text}</span>
        </p>
      )}

      <p className="cr-line">
        {/* La hora abre el renglón, antes del logo y de las insignias: es el
            único dato que todas las filas llevan igual, así que en columna se
            lee de un barrido sin que mueva de lugar al resto. */}
        <Hora at={m.createdAt} />

        {/* De dónde vino el mensaje. Va antes que las insignias, a la
            misma altura, para que el renglón arranque siempre igual. */}
        {plataforma && (
          <img
            className="cr-platform"
            src={platformLogo(plataforma.slug, plataforma.color)}
            alt={plataforma.label}
            title={plataforma.label}
            style={{ width: Math.round(size * 0.85), height: Math.round(size * 0.85) }}
          />
        )}

        {m.badges.length > 0 || m.rawBadges?.length ? (
          <span className="cr-badges">
            <BadgeRow
              badges={m.badges}
              rawBadges={m.rawBadges}
              images={badgeImages}
              size={Math.round(size * 0.85)}
              platform={m.platform}
            />
          </span>
        ) : null}

        <b className="cr-user" style={{ color: readableColor(m.color) }}>
          {m.user}
          <Login login={m.login} />
        </b>

        {/* En un sub el aviso *es* la línea: lo que escribió, si escribió,
            va abajo. En una racha de ver el stream pasa al revés — el mensaje
            es lo que la persona quiso decir y la racha lo acompaña— así que
            se dibuja como un mensaje normal. */}
        {/* En un sub o una raid la línea son el nombre y los números; lo que
            haya escrito va abajo. En una racha de ver el stream, en cambio, el
            mensaje es lo que la persona quiso decir, así que va acá. */}
        {m.notice && m.notice.kind !== 'watch-streak' && m.notice.kind !== 'cheer' ? (
          <Datos notice={m.notice} />
        ) : (
          <span className="cr-text">
            <Body message={m} />
          </span>
        )}
      </p>

      {m.notice && m.notice.kind !== 'watch-streak' && m.notice.kind !== 'cheer' && m.text && (
        <p className="cr-notice-msg">
          <Body message={m} />
        </p>
      )}

      {m.deleted && <p className="cr-deleted">{avisoDeBorrado(m.deleted)}</p>}
    </article>
  )
})

interface Props {
  messages: ChatMessage[]
  /** Arte real de las insignias, si el preset lo trae guardado. */
  badgeImages?: Record<string, string>
  /** Tamaño del texto, en px. Las insignias y los emotes lo siguen. */
  size: number
  /**
   * Marcar de qué plataforma vino cada mensaje.
   *
   * Sólo tiene sentido con las dos mezcladas: con una sola, todos los mensajes
   * vendrían del mismo lado y la marca sería ruido.
   */
  showPlatform?: boolean
}

export default function ChatList({ messages, badgeImages, size, showPlatform }: Props) {
  return (
    <>
      {messages.map((m) => (
        <MessageRow
          key={m.id}
          message={m}
          badgeImages={badgeImages}
          size={size}
          showPlatform={showPlatform}
        />
      ))}
    </>
  )
}
