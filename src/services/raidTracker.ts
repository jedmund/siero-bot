import {
  DiscordAPIError,
  EmbedBuilder,
  Events,
  RESTJSONErrorCodes,
  TextChannel,
  type Client,
  type Message,
  type MessageReaction,
  type PartialMessageReaction,
} from "discord.js"
import { createRaidStore, type RaidSignup, type RaidStore } from "./raidStore.js"
import { runtime } from "./lifecycle.js"

export const ELEMENTS = [
  { name: "Fire", emoji: "🔴" },
  { name: "Water", emoji: "🔵" },
  { name: "Earth", emoji: "🟠" },
  { name: "Wind", emoji: "🟢" },
  { name: "Light", emoji: "🟡" },
  { name: "Dark", emoji: "🟣" },
] as const

const NOBODY = "No one"
const UPDATE_DELAY_MS = 250
const RETRY_MS = 60_000
/** Raids that started longer ago than this are closed without a ping. */
export const LATE_PING_LIMIT_MS = 15 * 60_000

const GONE: unknown[] = [
  RESTJSONErrorCodes.UnknownMessage,
  RESTJSONErrorCodes.UnknownChannel,
  RESTJSONErrorCodes.MissingAccess,
]
const isGone = (error: unknown) => error instanceof DiscordAPIError && GONE.includes(error.code)

interface ActiveRaid {
  raid: RaidSignup
  message: Message
  dirty: Set<string>
  timer?: ReturnType<typeof setTimeout>
  updateTimer?: ReturnType<typeof setTimeout>
  /** Serialises edits so an older signup sheet never overwrites a newer one. */
  queue: Promise<void>
}

export class RaidTracker {
  /** Raids whose save failed have nothing to claim but must still be announced. */
  private unsaved = new Set<string>()
  private active = new Map<string, ActiveRaid>()
  private retries = new Set<ReturnType<typeof setTimeout>>()
  private stopped = false
  private client?: Client
  constructor(private openStore: () => RaidStore = createRaidStore, private now = Date.now) {}

  private storeInstance?: RaidStore
  private get store() { return this.storeInstance ??= this.openStore() }

  /** Starts listening for reactions and resumes raids saved before a restart. */
  async start(client: Client) {
    this.client = client
    client.on(Events.MessageReactionAdd, this.onReaction)
    client.on(Events.MessageReactionRemove, this.onReaction)
    await this.restore()
  }

  /** Tracks a newly posted signup. A storage failure does not cancel the raid. */
  async add(raid: RaidSignup, message: Message) {
    try {
      await this.store.save(raid)
    } catch (error) {
      this.unsaved.add(raid.messageId)
      console.error(`Raid ${raid.messageId} was not saved and will not survive a restart`, error)
    }
    this.track(raid, message)
  }

  /** Stops timers but leaves saved raids for the next process. */
  async stop() {
    this.stopped = true
    this.client?.off(Events.MessageReactionAdd, this.onReaction)
    this.client?.off(Events.MessageReactionRemove, this.onReaction)
    for (const timer of this.retries) clearTimeout(timer)
    const entries = [...this.active.values()]
    this.active.clear()
    for (const entry of entries) {
      clearTimeout(entry.timer)
      clearTimeout(entry.updateTimer)
    }
    await Promise.allSettled(entries.map(entry => entry.queue))
    await this.storeInstance?.close()
  }

  private async restore() {
    let raids: RaidSignup[]
    try {
      raids = await this.store.list()
    } catch (error) {
      console.error("Could not load saved raids; retrying in a minute", error)
      this.retry(() => this.restore())
      return
    }
    await Promise.all(raids.map(raid => this.resume(raid)))
  }

  private async resume(raid: RaidSignup) {
    if (this.stopped || this.active.has(raid.messageId)) return
    try {
      const channel = await this.client!.channels.fetch(raid.channelId)
      if (!(channel instanceof TextChannel)) {
        await this.store.claim(raid.messageId)
        return
      }
      const message = await channel.messages.fetch(raid.messageId)
      if (this.stopped) return
      const entry = this.track(raid, message)
      // Reactions may have changed while the bot was offline.
      this.refresh(entry, ELEMENTS.map(element => element.emoji))
      console.info(`Resumed raid ${raid.messageId}`)
    } catch (error) {
      if (isGone(error)) {
        console.warn(`Closing raid ${raid.messageId}: its message is no longer available`)
        await this.store.claim(raid.messageId).catch((cause: unknown) => { console.error("Could not close raid", cause) })
        return
      }
      console.error(`Could not resume raid ${raid.messageId}; retrying in a minute`, error)
      this.retry(() => this.resume(raid))
    }
  }

  private retry(task: () => Promise<void>) {
    if (this.stopped) return
    const timer = setTimeout(() => {
      this.retries.delete(timer)
      runtime.background(task(), "Raid retry failed")
    }, RETRY_MS)
    this.retries.add(timer)
  }

  private track(raid: RaidSignup, message: Message) {
    const entry: ActiveRaid = { raid, message, dirty: new Set(), queue: Promise.resolve() }
    this.active.set(raid.messageId, entry)
    entry.timer = setTimeout(() => {
      runtime.background(this.finish(entry), `Raid ${raid.messageId} could not be finished`)
    }, Math.max(0, raid.endsAt - this.now()))
    return entry
  }

  private onReaction = (reaction: MessageReaction | PartialMessageReaction, user: { id: string }) => {
    const entry = this.active.get(reaction.message.id)
    const emoji = reaction.emoji.name
    if (!entry || !emoji || user.id === this.client?.user?.id) return
    if (ELEMENTS.some(element => element.emoji === emoji)) this.refresh(entry, [emoji])
  }

  /** Coalesces bursts of reactions into one edit. */
  private refresh(entry: ActiveRaid, emojis: string[]) {
    for (const emoji of emojis) entry.dirty.add(emoji)
    entry.updateTimer ??= setTimeout(() => {
      entry.updateTimer = undefined
      const dirty = [...entry.dirty]
      entry.dirty.clear()
      entry.queue = entry.queue.then(async () => {
        const embed = await this.rebuild(entry.message, dirty)
        if (embed && this.active.has(entry.raid.messageId)) await entry.message.edit({ embeds: [embed] })
      }).catch((error: unknown) => { console.error(`Could not update raid ${entry.raid.messageId}`, error) })
      runtime.background(entry.queue, "Raid update failed")
    }, UPDATE_DELAY_MS)
  }

  /** Reads the listed elements' signups from Discord, which is the source of truth. */
  private async rebuild(message: Message, emojis: readonly string[]) {
    const fresh = await message.fetch()
    if (!fresh.embeds[0]) return null
    const embed = EmbedBuilder.from(fresh.embeds[0])
    const fields = [...(embed.data.fields ?? [])]
    for (const emoji of emojis) {
      const index = fields.findIndex(field => field.name.includes(emoji))
      if (index === -1) continue
      const users = await fresh.reactions.cache.get(emoji)?.users.fetch()
      const signups = users?.filter(user => !user.bot).map(user => `<@${user.id}>`) ?? []
      fields[index] = { ...fields[index], value: signups.join("\n") || NOBODY }
    }
    return embed.setFields(fields)
  }

  private async finish(entry: ActiveRaid) {
    const { raid, message } = entry
    this.active.delete(raid.messageId)
    clearTimeout(entry.updateTimer)
    await entry.queue
    // Read the sheet before claiming, so an outage cannot consume the raid.
    let embed: EmbedBuilder | null = null
    try {
      embed = await this.rebuild(message, ELEMENTS.map(element => element.emoji))
    } catch (error) {
      if (!isGone(error)) {
        console.error(`Using the last known signups for raid ${raid.messageId}`, error)
        embed = message.embeds[0] ? EmbedBuilder.from(message.embeds[0]) : null
      }
    }
    let claimed = true
    try {
      claimed = await this.store.claim(raid.messageId)
    } catch (error) {
      // Prefer a possible duplicate after a restart to silently skipping the raid.
      console.error(`Could not claim raid ${raid.messageId}; announcing it anyway`, error)
    }
    const unsaved = this.unsaved.delete(raid.messageId)
    if (!claimed && !unsaved) return

    if (!embed) {
      console.warn(`Closed raid ${raid.messageId}: its signup sheet is no longer available`)
      return
    }
    if (this.now() - raid.endsAt <= LATE_PING_LIMIT_MS) await this.announce(raid, message, embed)
    else console.warn(`Raid ${raid.messageId} started too long ago to announce`)
    await message.edit({
      content: `Organized a run for ${raid.raidName} that started <t:${Math.floor(raid.startsAt / 1000)}:R>`,
      embeds: [EmbedBuilder.from(embed).setDescription(`${embed.data.description ?? ""}\n\n**Raid time has passed!**`)],
    })
  }

  private async announce(raid: RaidSignup, message: Message, sheet: EmbedBuilder) {
    if (!(message.channel instanceof TextChannel)) return
    const fields = sheet.data.fields ?? []
    const ids = new Set(fields.flatMap(field => [...field.value.matchAll(/<@(\d+)>/g)].map(match => match[1])))
    const mentions = [...ids].map(id => `<@${id}> `).join("")
    await message.channel.send({
      content: `${mentions}${raid.raidName} is starting! Here's the final signup sheet:`,
      embeds: [
        new EmbedBuilder()
          .setTitle(sheet.data.title ?? raid.raidName)
          .setDescription(`**${raid.raidName} is starting now!**\n\nFinal signup sheet:`)
          .setColor(0x00ff00)
          .setFields(fields),
      ],
    })
  }

}

export const raidTracker = new RaidTracker()
