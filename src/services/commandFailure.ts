import { randomBytes } from "node:crypto"
import { container } from "@sapphire/framework"
import {
  DiscordAPIError,
  type ChatInputCommandInteraction,
  type MessageComponentInteraction,
} from "discord.js"
import { CatalogueValidationError } from "./api.js"
import { CatalogueUnavailableError } from "./cache.js"
import { GachaApiError } from "./gachaClient.js"
import { RateupInputError } from "./rateupInput.js"
import { SimulationValidationError } from "./simulation.js"

/** Carries a specific user-facing message for an unexpected failure. */
export class CommandFailure extends Error {}

const isInvalidInput = (error: unknown): error is Error =>
  error instanceof RateupInputError ||
  error instanceof CatalogueValidationError ||
  error instanceof SimulationValidationError

function describe(error: unknown) {
  if (
    error instanceof CommandFailure ||
    error instanceof GachaApiError ||
    error instanceof CatalogueUnavailableError
  )
    return error.message
  // Handlers may already have saved data, so do not claim nothing happened.
  return "Something went wrong and I couldn't finish this command."
}

/** Logs a failure and always attempts to tell the user. Never rejects. */
export async function reportCommandFailure(
  interaction: ChatInputCommandInteraction | MessageComponentInteraction,
  error: unknown,
) {
  // A wrapped validation error is still the user's input, not a failure.
  if (error instanceof CommandFailure && isInvalidInput(error.cause))
    error = error.cause
  let content: string
  let label = "Invalid input"
  if (isInvalidInput(error)) content = error.message
  else {
    const id = randomBytes(4).toString("hex")
    label = `Command failure ${id}`
    content = `${describe(error)}\nError ID: \`${id}\``
    const name = interaction.isChatInputCommand()
      ? `/${[interaction.commandName, interaction.options.getSubcommand(false)].filter(Boolean).join(" ")}`
      : `component ${interaction.customId.split(":", 1)[0]}`
    const cause = error instanceof CommandFailure ? error.cause : error
    const code = cause instanceof DiscordAPIError ? ` discord=${cause.code}` : ""
    container.logger.error(
      `${label}: ${name} interaction=${interaction.id} guild=${interaction.guildId ?? "none"} channel=${interaction.channelId ?? "none"}${code}`,
      error,
    )
  }
  try {
    if (interaction.deferred || interaction.replied)
      await interaction.editReply({ content, embeds: [], components: [] })
    else await interaction.reply({ content, ephemeral: true })
  } catch (replyError) {
    container.logger.error(`${label}: could not notify the user`, replyError)
  }
}
