import { ELEMENTS, raidTracker } from "../services/raidTracker.js"
import { acknowledge } from "../services/interaction.js"
import { CommandFailure } from "../services/commandFailure.js"
import {
  EmbedBuilder,
  ChatInputCommandInteraction,
  TextChannel,
  PermissionFlagsBits,
} from "discord.js"
import { Subcommand } from "@sapphire/plugin-subcommands"
import { ApplyOptions } from "@sapphire/decorators"

const COMMAND_ID = process.env.RAID_COMMAND_ID ?? ""

// Everything needed to post a signup sheet and track its reactions.
const REQUIRED_PERMISSIONS = {
  "View Channel": PermissionFlagsBits.ViewChannel,
  "Send Messages": PermissionFlagsBits.SendMessages,
  "Embed Links": PermissionFlagsBits.EmbedLinks,
  "Add Reactions": PermissionFlagsBits.AddReactions,
  "Read Message History": PermissionFlagsBits.ReadMessageHistory,
}

/** How long a raid with no delay stays open for signups. */
const IMMEDIATE_SIGNUP_MS = 10_000

type Raid = {
  name: string
  role: string
}

const RAIDS: Record<string, Raid> = {
  HEXACHROMATIC: {
    name: "Hexachromatic Hierarch",
    role: "1216359309869580368",
  },
  DARK_RAPTURE: {
    name: "Dark Rapture Zero",
    role: "1216359321340739614",
  },
  DESTRUCTION_INCARNATE: {
    name: "Destruction Incarnate",
    role: "1443461126271664244",
  }
}

@ApplyOptions<Subcommand.Options>({
  description: "Create a raid ping for a specific raid",
  subcommands: [
    {
      name: "create",
      chatInputRun: "chatInputCreate",
    },
  ],
})
export class RaidCommand extends Subcommand {
  public override registerApplicationCommands(registry: Subcommand.Registry) {
    registry.registerChatInputCommand(
      (builder) => {
        builder
          .setName("raid")
          .setDescription("Create a raid ping for a specific raid")
          .addSubcommand((subcommand) =>
            subcommand
              .setName("create")
              .setDescription("Create a new raid ping")
              .addStringOption((option) =>
                option
                  .setName("raid")
                  .setDescription("The raid to ping for")
                  .setRequired(true)
                  .addChoices(
                    { name: RAIDS.HEXACHROMATIC.name, value: "hexachromatic" },
                    { name: RAIDS.DARK_RAPTURE.name, value: "dark_rapture" },
                    { name: RAIDS.DESTRUCTION_INCARNATE.name, value: "destruction_incarnate" }
                  )
              )
              .addIntegerOption((option) =>
                option
                  .setName("hours")
                  .setDescription("Hours from now (optional)")
                  .setRequired(false)
                  .setMinValue(0)
                  .setMaxValue(12)
              )
              .addIntegerOption((option) =>
                option
                  .setName("minutes")
                  .setDescription("Minutes from now (optional)")
                  .setRequired(false)
                  .setMinValue(0)
                  .setMaxValue(59)
              )
          )
      },
      {
        idHints: [COMMAND_ID],
      }
    )
  }

  public async chatInputCreate(interaction: ChatInputCommandInteraction) {
    await acknowledge(interaction)
    try {
      await this.createRaid(interaction)
    } catch (error) {
      throw new CommandFailure("I couldn't finish setting up the raid signup. Please try again later.", { cause: error })
    }
  }

  private async createRaid(interaction: ChatInputCommandInteraction) {
    if (!interaction.guild || !(interaction.channel instanceof TextChannel)) {
      await interaction.editReply("Raid signup is available in server text channels.")
      return
    }
    const missing = Object.entries(REQUIRED_PERMISSIONS)
      .filter(([, flag]) => !interaction.appPermissions.has(flag))
      .map(([name]) => name)
    if (missing.length > 0) {
      console.warn(`Raid creation blocked in channel ${interaction.channelId}; missing: ${missing.join(", ")}`)
      await interaction.editReply(`I can't create a raid signup here. I'm missing these channel permissions: ${missing.join(", ")}.`)
      return
    }
    // Get raid parameters
    const raidType = interaction.options.getString("raid", true)
    const hours = interaction.options.getInteger("hours") ?? 0
    const minutes = interaction.options.getInteger("minutes") ?? 0
    let raid: Raid
    switch (raidType) {
      case "hexachromatic":
        raid = RAIDS.HEXACHROMATIC
        break
      case "dark_rapture":
        raid = RAIDS.DARK_RAPTURE
        break
      case "destruction_incarnate":
        raid = RAIDS.DESTRUCTION_INCARNATE
        break
      default:
        throw new Error(`Invalid raid type: ${raidType}`)
    }

    // Get timing info
    const { isStartingNow, startTime, discordTimestamp, discordRelativeTime } =
      this.calculateTiming(hours, minutes)

    // Create embed
    const embed = this.createInitialEmbed(raid.name, discordTimestamp)

    // Create message
    const pingMessage = this.createPingMessage(
      raid,
      isStartingNow,
      discordRelativeTime
    )

    const channel = interaction.channel
    const message = await channel.send({
      content: pingMessage,
      embeds: [embed],
    })
    // Track before reacting so signups made during setup are not missed.
    await raidTracker.add(
      {
        guildId: interaction.guild.id,
        channelId: channel.id,
        messageId: message.id,
        raidName: raid.name,
        startsAt: startTime,
        endsAt: isStartingNow ? startTime + IMMEDIATE_SIGNUP_MS : startTime,
      },
      message,
    )
    for (const element of ELEMENTS) await message.react(element.emoji)
    // Keep the deferred reply until setup succeeds so failures can be reported.
    await interaction.deleteReply()
  }

  // Methods: Embed builders

  private createInitialEmbed(
    raidName: string,
    timestamp: string
  ): EmbedBuilder {
    const elementFields = ELEMENTS.map((element) => ({
      name: `${element.emoji} ${element.name}`,
      value: "No one",
      inline: true,
    }))

    return new EmbedBuilder()
      .setTitle(`${raidName} Signup Sheet`)
      .setDescription(`Raid starting at ${timestamp}`)
      .setColor(0x0099ff)
      .addFields(elementFields)
  }

  // Methods: Helpers

  private calculateTiming(hours: number, minutes: number) {
    const timeOffset = hours * 60 + minutes
    const isStartingNow = hours === 0 && minutes === 0

    const now = new Date()
    const cleanTime = new Date(now)
    cleanTime.setSeconds(0)
    cleanTime.setMilliseconds(0)

    const startTime = isStartingNow
      ? now.getTime()
      : cleanTime.getTime() + timeOffset * 60 * 1000

    const unixTime = Math.floor(startTime / 1000)

    return {
      isStartingNow,
      startTime,
      discordTimestamp: `<t:${unixTime}:t>`,
      discordRelativeTime: `<t:${unixTime}:R>`,
    }
  }

  private createPingMessage(
    raid: Raid,
    isStartingNow: boolean,
    relativeTime: string
  ): string {
    return isStartingNow
      ? `<@&${raid.role}> Organizing a run for ${raid.name} starting now!`
      : `<@&${raid.role}> Organizing a run for ${raid.name} ${relativeTime}`
  }
}
