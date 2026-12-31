import {
  Events,
  Listener,
  type ChatInputCommandErrorPayload,
} from "@sapphire/framework"
import {
  SubcommandPluginEvents,
  type ChatInputSubcommandErrorPayload,
} from "@sapphire/plugin-subcommands"
import { reportCommandFailure } from "../services/commandFailure.js"

// These reuse the built-in listeners' names to replace them, which avoids
// logging every failure twice.
export class CommandErrorListener extends Listener<
  typeof Events.ChatInputCommandError
> {
  public constructor(context: Listener.LoaderContext) {
    super(context, {
      name: "CoreChatInputCommandError",
      event: Events.ChatInputCommandError,
    })
  }

  public run(error: unknown, { interaction }: ChatInputCommandErrorPayload) {
    return reportCommandFailure(interaction, error)
  }
}

export class SubcommandErrorListener extends Listener<
  typeof SubcommandPluginEvents.ChatInputSubcommandError
> {
  public constructor(context: Listener.LoaderContext) {
    super(context, {
      name: "PluginChatInputSubcommandError",
      event: SubcommandPluginEvents.ChatInputSubcommandError,
    })
  }

  public run(error: unknown, { interaction }: ChatInputSubcommandErrorPayload) {
    return reportCommandFailure(interaction, error)
  }
}
