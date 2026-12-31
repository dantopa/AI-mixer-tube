/** A plugin that is not going to run, and why. The message is for the person who tried to add it. */
export class PluginRefused extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options)
    this.name = 'PluginRefused'
  }
}
