import {
  Events,
  Listener,
  type UnknownChatInputCommandPayload,
} from "@sapphire/framework"

// Sapphire drops these silently, which users see as an unresponsive application.
export class UnknownChatInputCommandListener extends Listener<
  typeof Events.UnknownChatInputCommand
> {
  public constructor(context: Listener.Context) {
    super(context, { event: Events.UnknownChatInputCommand })
  }

  public run({ interaction, context }: UnknownChatInputCommandPayload) {
    this.container.logger.warn(
      `No handler for /${context.commandName} command=${context.commandId} interaction=${interaction.id}`,
    )
  }
}
