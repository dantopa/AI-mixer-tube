/**
 * Sources written by other people. To add one:
 *
 *     const offer = await inspectPlugin(address)          // nothing runs; the person reads what it asks for
 *     const installed = approvePlugin(offer, granted)     // plain data: store it
 *     const source = launchPlugin(installed)              // a `SourceConnector` like any other, now and on every visit
 *     await source.connect()                              // right after installing: tells whether the settings work
 *
 * `inspectPlugin` and `approvePlugin` throw a `PluginRefused`, whose message is for the person.
 */
export { approvePlugin, inspectPlugin, type InstalledPlugin } from './inspect.ts'
export { launchPlugin, pluginSourceId } from './connector.ts'
export { PluginRefused } from './refused.ts'
export type { PluginManifest } from './manifest.ts'
