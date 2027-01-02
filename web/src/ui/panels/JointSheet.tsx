import { useSignal } from '@preact/signals'
import { useEffect } from 'preact/hooks'
import type { Booth } from '../../app/booth.ts'
import { SAMPLE_RATE } from '../../core/audio.ts'
import { landsAt, moveIn, moveOut, possible, reshape, restyle, shapeOf } from '../../core/mix/edit.ts'
import type { PlanFacts } from '../../core/mix/planner.ts'
import { beatTime } from '../../core/mix/set.ts'
import { STYLES, type Transition } from '../../core/mix/transition.ts'
import { Icon } from '../bits/Icon.tsx'
import { Sheet } from '../bits/Sheet.tsx'
import { inksOf } from '../inks.ts'
import { close } from '../sheets.ts'
import { Zip } from '../stage/Zip.tsx'
import { bars, doing, percent, plainTitle, STYLE_NAMES, STYLE_TELLS } from '../words.ts'

/** Seconds of the old song heard before the change when trying it. */
const LEAD_IN = 4

/** One change of song, to listen to it and to make it your own. */
export function JointSheet({ booth, from, to }: { booth: Booth; from: string; to: string }) {
  const plan = booth.plan.value
  const index = booth.changes.value.findIndex((c) => c.from === from && c.to === to)
  const ideas = useSignal<Transition[] | null>(null)
  const listening = useSignal(false)
  useEffect(() => {
    booth.hold([from, to])
    return () => booth.hold([])
  }, [])
  const songs = booth.songs.value
  const [a, b] = [songs.find((s) => s.id === from), songs.find((s) => s.id === to)]
  const [out, into] = [booth.playsWith(from), booth.playsWith(to)]
  if (!plan || index < 0 || !a || !b || !out || !into) {
    return (
      <Sheet title="El enganche" onClose={close}>
        <p>Estos dos ya no van uno atrás del otro.</p>
      </Sheet>
    )
  }
  const t = plan.transitions[index]
  const change = booth.changes.value[index]
  const inks = inksOf(songs)
  const { fixed } = booth.now.value
  // The song that leaves cannot do it before it has finished coming in.
  const landed = landsAt(plan.transitions[index - 1], out)
  // Three seconds less: what it may gain on its way back to its own speed.
  const leaves = (next: Transition) => plan.spans[index].alone + (beatTime(out, next.outBeat) - landed - 3) * SAMPLE_RATE
  // What is already in the mix only changes if it is played again.
  const again = (next?: Transition) =>
    listening.value || index < fixed || (next && leaves(next) < booth.fixedUntil()) ? LEAD_IN : undefined
  const lost = [a, b].find((s) => booth.hearing.value.get(s.id)?.state === 'failed')
  const stuck = lost !== undefined && !out.beatless
  const listen = () => {
    listening.value = true
    booth.hearChange(change, LEAD_IN)
    if (!booth.playing.value) void booth.play()
  }
  const can = (next: Transition) => possible(next, out, into, landed)
  const set = (next: Transition) => {
    if (can(next)) booth.wish(from, to, { fixed: next }, again(next))
  }
  const another = async () => {
    // Each idea once, in the DJ's own order; then around again.
    const left = ideas.value?.length ? ideas.value : await booth.others(from, to)
    if (left.length === 0) return
    ideas.value = left.slice(1)
    listening.value = true
    booth.wish(from, to, { fixed: left[0] }, LEAD_IN)
    if (!booth.playing.value) void booth.play()
  }
  const shape = shapeOf(t)
  const lengths = [2, 4, 8, 12, 16, 24]
  const total = shape.before + shape.after
  const resize = (n: number) => reshape(t, shape.after === 0 ? n : Math.ceil(n / 2), shape.after === 0 ? 0 : Math.floor(n / 2))
  const shorter = lengths.filter((n) => n < total).at(-1)
  const longer = lengths.find((n) => n > total)
  const slide = (move: typeof moveOut, song: typeof out, by: number) => {
    const next = move(t, by, song)
    return can(next) ? () => set(next) : undefined
  }

  return (
    <Sheet title="El enganche" onClose={close} wide>
      <Zip
        booth={booth}
        index={index}
        inks={[inks.get(from)!, inks.get(to)!]}
        onSlide={(song, n) => set(song === 0 ? moveOut(t, n, out) : moveIn(t, n, into))}
      />
      {lost && (
        <p class="wrong">
          {plainTitle(lost.title)}: {doing(booth.hearing.value.get(lost.id))}
        </p>
      )}
      <div class="try">
        <button type="button" class="big" disabled={stuck} onClick={listen}>
          <Icon name="ear" /> Escuchar
        </button>
        <button type="button" class="big ghost" disabled={lost !== undefined} onClick={() => void another()}>
          Probá otro
        </button>
      </div>
      <p class="hint">Arrastrá cualquiera de las dos ondas, o correlas de a un compás:</p>
      <div class="slides">
        <Slider
          name={plainTitle(a.title)}
          role="Se va"
          ink={inks.get(from)!.main}
          back={slide(moveOut, out, -1)}
          on={slide(moveOut, out, 1)}
        />
        <Slider
          name={plainTitle(b.title)}
          role="Entra"
          ink={inks.get(to)!.main}
          back={slide(moveIn, into, -1)}
          on={slide(moveIn, into, 1)}
        />
      </div>
      <fieldset class="choice">
        <legend>Cómo</legend>
        {STYLES.map((s) => (
          <label key={s}>
            <input type="radio" name="trick" checked={t.style === s} disabled={!can(restyle(t, s))} onChange={() => set(restyle(t, s))} />
            <span>{STYLE_NAMES[s]}</span>
          </label>
        ))}
        <p>{STYLE_TELLS[t.style]}</p>
      </fieldset>
      <div class="steppers">
        {t.beats > 0 && (
          <Stepper
            label="Suenan juntos"
            value={bars(total)}
            less={shorter !== undefined ? () => set(resize(shorter)) : undefined}
            more={longer !== undefined && can(resize(longer)) ? () => set(resize(longer)) : undefined}
          />
        )}
        <Stepper
          label="Afinar el que entra"
          value={`${t.nudge > 0 ? '−' : t.nudge < 0 ? '+' : ''}${Math.abs(Math.round(t.nudge * 1000))} ms`}
          less={() => set({ ...t, nudge: t.nudge + 0.004 })}
          more={() => set({ ...t, nudge: t.nudge - 0.004 })}
          hint="Si los golpes suenan dobles"
        />
      </div>
      <Verdict facts={plan.facts[index]} t={t} />
      {booth.wishFor(from, to) && (
        <div class="actions">
          <button
            type="button"
            onClick={() => {
              ideas.value = null
              booth.wish(from, to, null, again())
            }}
          >
            <Icon name="back" /> Que lo elija él
          </button>
        </div>
      )}
    </Sheet>
  )
}

function Slider({ name, role, ink, back, on }: { name: string; role: string; ink: string; back?: () => void; on?: () => void }) {
  return (
    <div class="slide" style={{ '--ink': ink }}>
      <span>
        {role} <strong>{name}</strong>
      </span>
      <button type="button" class="round quiet" disabled={!back} onClick={back} aria-label={`${name}: un compás antes`}>
        <Icon name="left" />
      </button>
      <button type="button" class="round quiet" disabled={!on} onClick={on} aria-label={`${name}: un compás después`}>
        <Icon name="right" />
      </button>
    </div>
  )
}

function Stepper({
  label,
  value,
  less,
  more,
  hint,
}: {
  label: string
  value: string
  less?: () => void
  more?: () => void
  hint?: string
}) {
  return (
    <div class="stepper" role="group" aria-label={label}>
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <button type="button" class="round quiet" disabled={!less} onClick={less} aria-label="Menos">
        <Icon name="out" />
      </button>
      <output aria-live="polite">{value}</output>
      <button type="button" class="round quiet" disabled={!more} onClick={more} aria-label="Más">
        <Icon name="plus" />
      </button>
    </div>
  )
}

/** What the DJ thinks of it, before anybody hears it. */
function Verdict({ facts, t }: { facts: PlanFacts; t: Transition }) {
  const lines: [good: boolean, text: string][] = []
  lines.push(facts.onPhrase ? [true, 'Cambian de mano donde arranca una frase'] : [false, 'Cambian de mano en el medio de una frase'])
  if (t.beats > 0 && facts.voices > 0.5) lines.push([false, 'Cantan los dos a la vez un rato'])
  else if (facts.sungIn) lines.push([true, 'La voz del nuevo entra justo en el cambio'])
  if (t.loop) lines.push([true, `El que se va repite ${bars(Math.abs(t.loop) / t.perBar)} para estirar lo instrumental`])
  const bend = Math.abs(facts.tempoChange)
  if (t.beats > 0 && bend > 0.004)
    lines.push([
      bend < 0.06,
      `El que entra va ${percent(bend).slice(1)} más ${facts.tempoChange > 0 ? 'rápido' : 'lento'}: se llega de a poco`,
    ])
  if (t.beats > 0) {
    lines.push(facts.harmonyClash < 0.35 ? [true, 'Los tonos se llevan bien'] : [false, 'Los tonos se pelean mientras suenan juntos'])
    if (facts.hole > 5) lines.push([false, `Se hace un pozo de ${Math.round(facts.hole)} dB`])
    if (facts.bump > 5) lines.push([false, `Se amontonan ${Math.round(facts.bump)} dB`])
    if (facts.bassless > 0.3) lines.push([false, 'Queda un rato sin bajo'])
  }
  return (
    <ul class="verdict">
      {lines.map(([good, text]) => (
        <li key={text} class={good ? 'good' : 'bad'}>
          {text}
        </li>
      ))}
    </ul>
  )
}
