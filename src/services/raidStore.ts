import { createClient } from "@redis/client"

export interface RaidSignup {
  guildId: string
  channelId: string
  messageId: string
  raidName: string
  /** Epoch milliseconds shown to users as the start time. */
  startsAt: number
  /** Epoch milliseconds at which signups close and participants are pinged. */
  endsAt: number
}

export interface RaidStore {
  save(raid: RaidSignup): Promise<void>
  list(): Promise<RaidSignup[]>
  /** Removes the raid. Only one caller ever receives true for a saved raid. */
  claim(messageId: string): Promise<boolean>
  close(): Promise<void>
}

/** Keeps raids only for the life of the process; used without REDIS_URL. */
export class MemoryRaidStore implements RaidStore {
  private raids = new Map<string, RaidSignup>()
  save(raid: RaidSignup) {
    this.raids.set(raid.messageId, raid)
    return Promise.resolve()
  }
  list() { return Promise.resolve([...this.raids.values()]) }
  claim(messageId: string) { return Promise.resolve(this.raids.delete(messageId)) }
  close() { return Promise.resolve() }
}

const COMMAND_TIMEOUT_MS = 5000

export class RedisRaidStore implements RaidStore {
  private client
  private connecting?: Promise<unknown>
  constructor(url: string, private key = "siero:raids") {
    this.client = createClient({
      url,
      // Fail commands while disconnected instead of queueing them indefinitely.
      disableOfflineQueue: true,
      socket: { connectTimeout: COMMAND_TIMEOUT_MS },
    })
    // Without a listener a dropped connection would crash the process.
    this.client.on("error", (error: Error) => { console.error("Redis connection error:", error.message) })
  }

  async save(raid: RaidSignup) {
    await this.run(() => this.client.hSet(this.key, raid.messageId, JSON.stringify(raid)))
  }

  async list() {
    const entries = await this.run(() => this.client.hGetAll(this.key))
    const raids: RaidSignup[] = []
    for (const [id, value] of Object.entries(entries)) {
      try {
        raids.push(JSON.parse(value) as RaidSignup)
      } catch (error) {
        console.error(`Ignoring unreadable raid ${id}`, error)
      }
    }
    return raids
  }

  // HDEL is atomic, so overlapping deployments cannot both claim a raid.
  async claim(messageId: string) {
    return (await this.run(() => this.client.hDel(this.key, messageId))) === 1
  }

  close() {
    if (this.client.isOpen) this.client.destroy()
    return Promise.resolve()
  }

  private async run<T>(command: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new Error("Redis did not respond in time")) }, COMMAND_TIMEOUT_MS)
    })
    try {
      return await Promise.race([this.connected().then(command), timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  private async connected() {
    if (this.client.isReady) return
    // An open client reconnects by itself; calling connect() again would throw.
    this.connecting ??= (this.client.isOpen
      ? new Promise<void>(resolve => { this.client.once("ready", () => { resolve() }) })
      : this.client.connect()
    ).finally(() => { this.connecting = undefined })
    await this.connecting
  }
}

export function createRaidStore(url = process.env.REDIS_URL): RaidStore {
  if (url?.trim()) return new RedisRaidStore(url)
  console.warn("REDIS_URL is not set; active raid signups will be lost on restart")
  return new MemoryRaidStore()
}
