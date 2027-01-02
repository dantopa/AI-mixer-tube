import { speaksOurContract, type SourceConnector, type SourceId } from './contract.ts'
import type { SourceState } from './resolve/resolve.ts'
import type { Store } from './storage/store.ts'

export interface Registered {
  connector: SourceConnector
  /** May its songs be mixed. The connector asks; this is the answer. */
  mix: boolean
  /** The person added it, from this address, and can take it out. Null for those of the app. */
  plugin: string | null
}

/** Every source there is, in the person's order, and what the person decided about each. */
export class Registry {
  private readonly store: Store
  private readonly entries = new Map<SourceId, Registered & { stop?: () => void }>()
  private order: SourceId[]
  private off: Set<SourceId>
  onChange: () => void = () => {}

  private constructor(store: Store, order: SourceId[], off: SourceId[]) {
    this.store = store
    this.order = order
    this.off = new Set(off)
  }

  static async open(store: Store): Promise<Registry> {
    const [order, off] = await Promise.all([store.get<SourceId[]>('settings', 'order'), store.get<SourceId[]>('settings', 'off')])
    return new Registry(store, order ?? [], off ?? [])
  }

  /** [mayMix]: the app lets it mix, if it asks to. */
  add(connector: SourceConnector, { mayMix = true, plugin = null }: { mayMix?: boolean; plugin?: string | null } = {}): void {
    if (!speaksOurContract(connector.apiVersion)) throw new Error(`${connector.id} speaks version ${connector.apiVersion} of the contract`)
    this.entries.get(connector.id)?.stop?.()
    this.entries.set(connector.id, {
      connector,
      mix: mayMix && connector.capabilities.canMix,
      plugin,
      stop: connector.onStatus?.(() => this.onChange()),
    })
    this.onChange()
  }

  remove(id: SourceId): void {
    this.entries.get(id)?.stop?.()
    this.entries.delete(id)
    this.onChange()
  }

  get(id: SourceId): Registered | undefined {
    return this.entries.get(id)
  }

  /** The person's order; sources they have not placed yet come after, in the order they were added. */
  list(): Registered[] {
    return this.general().map((id) => this.entries.get(id)!)
  }

  general(): SourceId[] {
    return [...new Set([...this.order, ...this.entries.keys()])].filter((id) => this.entries.has(id))
  }

  isOn(id: SourceId): boolean {
    return !this.off.has(id)
  }

  states(): SourceState[] {
    return this.list().map(({ connector, mix }) => ({
      id: connector.id,
      enabled: this.isOn(connector.id),
      state: connector.status().state,
      canMix: mix,
      mixWith: connector.capabilities.mixWith,
    }))
  }

  setOrder(ids: SourceId[]): void {
    this.order = [...new Set(ids)]
    this.store.put('settings', 'order', this.order)
    this.onChange()
  }

  setEnabled(id: SourceId, on: boolean): void {
    if (on) this.off.delete(id)
    else this.off.add(id)
    this.store.put('settings', 'off', [...this.off])
    this.onChange()
  }
}
