import { Events, Listener } from "@sapphire/framework"
import type { Interaction } from "discord.js"

// Discord discards a first response sent more than three seconds after the
// interaction was created, so age on arrival separates late delivery from a slow handler.
export class LogChatInputCommandListener extends Listener<
  typeof Events.InteractionCreate
> {
  public constructor(context: Listener.Context) {
    super(context, { event: Events.InteractionCreate })
  }

  public run(interaction: Interaction) {
    if (!interaction.isChatInputCommand()) return
    const age = Date.now() - interaction.createdTimestamp
    const subcommand = interaction.options.getSubcommand(false)
    const name = [interaction.commandName, subcommand].filter(Boolean).join(" ")
    this.container.logger.info(
      `Received /${name} interaction=${interaction.id} age=${age}ms`,
    )
  }
}
