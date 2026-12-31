import { Events, Listener } from "@sapphire/framework"
import { ButtonInteraction } from "discord.js"

import { reportCommandFailure } from "../services/commandFailure.js"
import Gacha from "../services/gacha.js"

import { Promotion, Season } from "../utils/enums.js"
import fetchRateups from "../utils/fetchRateups.js"
import { RenderingUtils } from "../utils/rendering.js"
export class HandleSparkButtonInteractionListener extends Listener<
  typeof Events.InteractionCreate
> {
  public constructor(context: Listener.Context) {
    super(context, { event: Events.InteractionCreate })
  }

  public async run(interaction: ButtonInteraction) {
    if (
      !interaction.isButton() ||
      !interaction.customId.startsWith("copySpark:")
    )
      return

    // Ensure we have all parts: action, userId, gala, and season
    const parts = interaction.customId.split(":")
    if (parts.length < 4) return

    const [, sourceUserId, galaString, seasonString] = parts

    const gala = Promotion[galaString.toUpperCase() as keyof typeof Promotion]
    const season = Season[seasonString.toUpperCase() as keyof typeof Season]

    try {
      await interaction.deferReply()
      const rateups = await fetchRateups(sourceUserId)

      // Use the provided Gala for the Gacha instance
      const gacha = await Gacha.create(rateups, gala, season) // Ensure proper type for gala
      const result = await gacha.spark()

      const embed = RenderingUtils.renderSpark(result, rateups)
      await interaction.editReply({
        content: `Simulation using <@${sourceUserId}>’s current settings (including configured defaults).`,
        embeds: [embed],
      })
    } catch (error) {
      await reportCommandFailure(interaction, error)
    }
  }
}
