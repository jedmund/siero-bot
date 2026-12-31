import { runtime } from "../services/lifecycle.js"
import { acknowledge } from "../services/interaction.js"
import {
  EmbedBuilder,
  ChatInputCommandInteraction,
  Message,
  TextBasedChannel,
  APIEmbedField,
  MessageReaction,
  User,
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

type Element = {
  name: string
  emoji: string
  color: number
}

const ELEMENTS: Record<string, Element> = {
  FIRE: { name: "Fire", emoji: "🔴", color: 0xff0000 },
  WATER: { name: "Water", emoji: "🔵", color: 0x0000ff },
  EARTH: { name: "Earth", emoji: "🟠", color: 0xffa500 },
  WIND: { name: "Wind", emoji: "🟢", color: 0x00ff00 },
  LIGHT: { name: "Light", emoji: "🟡", color: 0xffff00 },
  DARK: { name: "Dark", emoji: "🟣", color: 0x800080 },
}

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
      // An unanswered deferral eventually becomes "The application did not respond".
      console.error("Raid creation failed", error)
      await interaction.editReply("I couldn't finish setting up the raid signup. Please try again later.")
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
    const { isStartingNow, discordTimestamp, discordRelativeTime } =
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
    // Add reactions for each element
    await this.addElementReactions(message)

    // Setup collector
    this.setupReactionCollector(
      message as Message,
      raid,
      isStartingNow,
      discordRelativeTime,
      minutes + hours * 60
    )
    // Keep the deferred reply until setup succeeds so failures can be reported.
    await interaction.deleteReply()
  }

  private async handleReaction(
    message: Message,
    reaction: MessageReaction,
    user: User,
    isAdd: boolean
  ): Promise<void> {
    if (user.bot) return

    try {
      // Get element from emoji
      const emoji = reaction.emoji.name
      const element = this.getElementFromEmoji(emoji)
      if (!element) return

      // Get current embed and find field
      const embed = await this.getCurrentEmbed(message)
      if (!embed) return

      const fieldIndex = this.findElementFieldIndex(embed, element.emoji)
      if (fieldIndex === -1) return

      // Update user in field
      const currentValue = embed.data.fields?.[fieldIndex].value ?? "No one"
      const newValue = this.updateUserInFieldValue(currentValue, user.id, isAdd)

      // Update embed with new field
      const updatedEmbed = this.updateEmbedField(embed, fieldIndex, newValue)
      await message.edit({ embeds: [updatedEmbed] })
    } catch (error) {
      console.error(`Error handling reaction:`, error)
    }
  }

  // Methods: Collection event handlers

  private async handleRaidEnd(
    message: Message,
    raid: Raid,
    discordRelativeTime: string
  ): Promise<void> {
    try {
      // Get current embed
      const embed = await this.getCurrentEmbed(message)
      if (!embed) return

      // Fetch the latest message to ensure we have all reactions
      const freshMessage = await message.fetch()

      // Process all current reactions one final time
      await this.processAllCurrentReactions(freshMessage, embed)

      // Update original message with finalized embed
      const finalEmbed = this.createFinalEmbed(embed, "Raid time has passed!")
      await message.edit({
        content: `Organized a run for ${raid.name} that started ${discordRelativeTime}`,
        embeds: [finalEmbed],
      })

      // Send follow-up message
      await this.sendStartingMessage(message, raid, embed)
    } catch (error) {
      console.error("Error in handling raid end:", error)
    }
  }

  // Methods: Message handlers

  private async sendStartingMessage(
    message: Message,
    raid: Raid,
    sourceEmbed: EmbedBuilder
  ): Promise<void> {
    const startEmbed = new EmbedBuilder()
      .setTitle(sourceEmbed.data.title ?? "")
      .setDescription(
        `**${raid.name} is starting now!**\n\nFinal signup sheet:`
      )
      .setColor(0x00ff00)

    // Copy fields
    if (sourceEmbed.data.fields) {
      startEmbed.setFields(sourceEmbed.data.fields)
    }

    // Extract all user IDs who signed up
    const userIds = this.extractAllUsers(sourceEmbed)

    // Create ping message with individual user mentions
    let pingContent = ""
    if (userIds.length > 0) {
      // Ping all participants
      pingContent = `${userIds.map((id) => `<@${id}>`).join(" ")} ${raid.name} is starting! Here's the final signup sheet:`
    } else {
      // Fallback if no one signed up
      pingContent = `${raid.name} is starting! Here's the final signup sheet:`
    }

    const channel = message.channel as TextBasedChannel
    if (channel && channel instanceof TextChannel) {
      await channel.send({
        content: pingContent,
        embeds: [startEmbed],
      })
    }
  }

  // Methods: Reaction collector

  private async addElementReactions(message: Message): Promise<void> {
    if (!message || typeof message !== "object" || !("react" in message)) return

    for (const element of Object.values(ELEMENTS)) {
      await message.react(element.emoji)
    }
  }

  private setupReactionCollector(
    message: Message,
    raid: Raid,
    isStartingNow: boolean,
    discordRelativeTime: string,
    timeOffset: number
  ): void {
    // Use higher idle timeout to prevent collector from ending prematurely during high activity
    const collector = message.createReactionCollector({
      filter: (reaction, user) =>
        !user.bot &&
        Object.values(ELEMENTS).some((e) => e.emoji === reaction.emoji.name),
      time: isStartingNow ? 10000 : timeOffset * 60 * 1000,
      dispose: true,
    })

    // Add a batching mechanism to handle bursts of reactions
    let pendingReactions: {
      reaction: MessageReaction
      user: User
      isAdd: boolean
    }[] = []
    let processingBatch = false

    const processBatch = async () => {
      if (processingBatch || pendingReactions.length === 0) return

      processingBatch = true

      // Create a copy of current batch and clear pending queue
      const currentBatch = [...pendingReactions]
      pendingReactions = []

      // Process each reaction in the batch
      for (const { reaction, user, isAdd } of currentBatch) {
        try {
          await this.handleReaction(message, reaction, user, isAdd)
        } catch (error) {
          console.error("Error processing reaction in batch:", error)
        }
      }

      processingBatch = false

      // If more reactions came in while processing, process them too
      if (pendingReactions.length > 0) {
        runtime.background(processBatch(), "Raid batch failed")
      }
    }

    // Schedule processing every 250ms to batch reactions
    const batchInterval = setInterval(() => { runtime.background(processBatch(), "Raid batch failed") }, 250)

    collector.on("collect", (reaction, user) => {
      // Add to batch instead of processing immediately
      pendingReactions.push({ reaction, user, isAdd: true })
    })

    collector.on("remove", (reaction, user) => {
      // Add to batch instead of processing immediately
      pendingReactions.push({ reaction, user, isAdd: false })
    })

    const unregister = runtime.registerCleanup(() => { clearInterval(batchInterval); collector.stop("shutdown") })
    collector.on("end", (_collected, reason) => {
      unregister()
      runtime.background((async () => {
      clearInterval(batchInterval)

      // Process any remaining reactions in the batch
      if (pendingReactions.length > 0) {
        processingBatch = false
        await processBatch()
      }

      if (reason !== "shutdown") await this.handleRaidEnd(message, raid, discordRelativeTime)
      })(), "Raid collector cleanup failed")
    })
  }

  // Methods: Embed builders

  private createInitialEmbed(
    raidName: string,
    timestamp: string
  ): EmbedBuilder {
    const elementFields = Object.values(ELEMENTS).map((element) => ({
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

  private createFinalEmbed(
    sourceEmbed: EmbedBuilder,
    additionalText: string
  ): EmbedBuilder {
    const embed = EmbedBuilder.from(sourceEmbed)
    const currentDesc = sourceEmbed.data.description ?? ""

    return embed.setDescription(`${currentDesc}\n\n**${additionalText}**`)
  }

  private async getCurrentEmbed(
    message: Message
  ): Promise<EmbedBuilder | null> {
    const freshMessage = await message.fetch()
    if (!freshMessage.embeds?.[0]) return null
    return EmbedBuilder.from(freshMessage.embeds[0])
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

  private extractAllUsers(embed: EmbedBuilder): string[] {
    // Get all unique user IDs from all fields
    const userSet = new Set<string>()

    embed.data.fields?.forEach((field) => {
      if (field.value && field.value !== "No one") {
        // Extract user IDs from the field value
        const matches = field.value.match(/<@(\d+)>/g)
        if (matches) {
          matches.forEach((match) => {
            // Extract just the ID from <@ID> format
            const userId = match.replace(/<@|>/g, "")
            userSet.add(userId)
          })
        }
      }
    })

    return Array.from(userSet)
  }

  private async processAllCurrentReactions(
    message: Message,
    embed: EmbedBuilder
  ): Promise<void> {
    try {
      // Get all reactions on the message
      const reactions = message.reactions.cache

      // Process each reaction matching our element emojis
      for (const [emojiName, reaction] of reactions.entries()) {
        // Check if this emoji is one of our element emojis
        const element = this.getElementFromEmoji(emojiName)
        if (!element) continue

        // Find the field index for this element
        const fieldIndex = this.findElementFieldIndex(embed, element.emoji)
        if (fieldIndex === -1) continue

        // Start with empty value (will be set to "No one" if there are no users)
        let newValue = ""

        // Fetch all users who reacted with this emoji
        const users = await reaction.users.fetch()
        const reactedUsers = users.filter((user) => !user.bot)

        if (reactedUsers.size === 0) {
          newValue = "No one"
        } else {
          // Build a list of all users who reacted with this emoji
          newValue = reactedUsers.map((user) => `<@${user.id}>`).join("\n")
        }

        // Update the embed field with the complete user list
        this.updateEmbedField(embed, fieldIndex, newValue)
      }
    } catch (error) {
      console.error("Error processing final reactions:", error)
    }
  }

  private findElementFieldIndex(
    embed: EmbedBuilder,
    emojiName: string
  ): number {
    return embed.data.fields?.findIndex((f) => f.name.includes(emojiName)) ?? -1
  }

  private getElementFromEmoji(emoji: string | null) {
    if (!emoji) return null
    const element = Object.values(ELEMENTS).find((e) => e.emoji === emoji)
    return element
  }

  private updateEmbedField(
    embed: EmbedBuilder,
    fieldIndex: number,
    newValue: string
  ): EmbedBuilder {
    const fields = embed.data.fields ?? []

    // Create a new array of fields with the updated value
    const updatedFields = fields.map((field: APIEmbedField, idx: number) =>
      idx === fieldIndex
        ? { name: field.name, value: newValue, inline: field.inline }
        : field
    )

    // Create a new embed with the updated fields
    return EmbedBuilder.from(embed).setFields(updatedFields)
  }

  private updateUserInFieldValue(
    currentValue: string,
    userId: string,
    isAdd: boolean
  ): string {
    const userMention = `<@${userId}>`

    // Adding user
    if (isAdd) {
      if (currentValue.includes(userMention)) return currentValue
      return currentValue === "No one"
        ? userMention
        : `${currentValue}\n${userMention}`
    }

    // Removing user
    const newValue = currentValue
      .replace(userMention, "")
      .replace(/\n\n/g, "\n")
      .replace(/^\n|\n$/g, "")
      .trim()

    return newValue || "No one"
  }
}
