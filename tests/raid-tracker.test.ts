import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { EventEmitter } from "node:events"
import test from "node:test"
import { Collection, TextChannel, type Client, type Message } from "discord.js"
import {
  MemoryRaidStore,
  RedisRaidStore,
  type RaidSignup,
  type RaidStore,
} from "../src/services/raidStore.js"
import { ELEMENTS, RaidTracker } from "../src/services/raidTracker.js"

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** One Discord channel holding one signup message, shared by every tracker. */
function discord() {
  const state = {
    sent: [] as string[],
    edits: [] as { content?: string; fields: string[] }[],
    users: new Map<string, string[]>(ELEMENTS.map((e) => [e.emoji, ["bot"]])),
    failFetch: false,
  }
  const channel = Object.create(TextChannel.prototype) as TextChannel
  let fields = ELEMENTS.map((e) => ({
    name: `${e.emoji} ${e.name}`,
    value: "No one",
  }))
  const message = {
    id: "99",
    channel,
    get embeds() {
      return [
        { toJSON: () => ({ title: "Sheet", description: "Soon", fields }) },
      ]
    },
    reactions: {
      cache: {
        get: (emoji: string) => ({
          users: {
            fetch: () =>
              Promise.resolve(
                new Collection(
                  state.users
                    .get(emoji)!
                    .map((id) => [id, { id, bot: id === "bot" }]),
                ),
              ),
          },
        }),
      },
    },
    fetch: () =>
      state.failFetch
        ? Promise.reject(new Error("Discord unavailable"))
        : Promise.resolve(message),
    edit: (payload: {
      content?: string
      embeds: { data: { fields: typeof fields } }[]
    }) => {
      fields = payload.embeds[0].data.fields
      state.edits.push({
        content: payload.content,
        fields: fields.map((field) => field.value),
      })
      return Promise.resolve()
    },
  }
  Object.assign(channel, {
    messages: { fetch: () => Promise.resolve(message) },
    send: (payload: { content: string }) => {
      state.sent.push(payload.content)
      return Promise.resolve()
    },
  })
  const connect = () =>
    Object.assign(new EventEmitter(), {
      user: { id: "bot" },
      channels: { fetch: () => Promise.resolve(channel) },
    }) as unknown as Client
  return { state, connect, message: message as unknown as Message }
}

const signup = (endsIn: number): RaidSignup => ({
  guildId: "10",
  channelId: "11",
  messageId: "99",
  raidName: "Destruction Incarnate",
  startsAt: Date.now() + endsIn,
  endsAt: Date.now() + endsIn,
})

async function restartsAndPingsOnce(open: () => RaidStore) {
  const { state, connect, message } = discord()
  const before = new RaidTracker(open)
  await before.start(connect())
  await before.add(signup(1200), message)
  await before.stop()

  // Signed up while the bot was offline.
  state.users.get("🔴")!.push("1")
  const overlapping = [new RaidTracker(open), new RaidTracker(open)]
  await Promise.all(overlapping.map((tracker) => tracker.start(connect())))
  await sleep(500)
  assert.equal(state.edits.at(-1)?.fields[0], "<@1>")
  await sleep(1100)
  assert.deepEqual(state.sent, [
    "<@1> Destruction Incarnate is starting! Here's the final signup sheet:",
  ])
  await Promise.all(overlapping.map((tracker) => tracker.stop()))
}

void test("raids resume after a restart and are announced once", async () => {
  const store = new MemoryRaidStore()
  await restartsAndPingsOnce(() => store)
})

void test("reactions added and removed after a restart update the sheet", async () => {
  const { state, connect } = discord()
  const store = new MemoryRaidStore()
  await store.save(signup(60_000))
  state.users.get("🔵")!.push("2")
  const tracker = new RaidTracker(() => store)
  const client = connect()
  await tracker.start(client)
  await sleep(300)
  assert.equal(state.edits.at(-1)?.fields[1], "<@2>")
  state.users.set("🔵", ["bot"])
  const reaction = { message: { id: "99" }, emoji: { name: "🔵" } }
  client.emit(
    "messageReactionRemove",
    reaction as never,
    { id: "2" } as never,
    {} as never,
  )
  await sleep(300)
  assert.equal(state.edits.at(-1)?.fields[1], "No one")
  await tracker.stop()
  assert.equal((await store.list()).length, 1)
})

void test("late raids ping only within fifteen minutes", async () => {
  for (const [minutes, pings] of [
    [14, 1],
    [16, 0],
  ]) {
    const { state, connect } = discord()
    const store = new MemoryRaidStore()
    await store.save(signup(-minutes * 60_000))
    const tracker = new RaidTracker(() => store)
    await tracker.start(connect())
    await sleep(100)
    assert.equal(state.sent.length, pings)
    assert.match(state.edits.at(-1)?.content ?? "", /^Organized a run/)
    assert.deepEqual(await store.list(), [])
    await tracker.stop()
  }
})

void test("storage and Discord read failures do not cost users their ping", async () => {
  const { state, connect, message } = discord()
  const down = () => Promise.reject(new Error("Redis unavailable"))
  const tracker = new RaidTracker(() => ({
    save: down,
    list: () => Promise.resolve([]),
    claim: down,
    close: () => Promise.resolve(),
  }))
  await tracker.start(connect())
  await tracker.add(signup(50), message)
  state.failFetch = true
  await sleep(200)
  assert.equal(state.sent.length, 1)
  await tracker.stop()
})

const redisUrl = process.env.RAID_TEST_REDIS_URL
void test(
  "Redis keeps raids across restarts and grants one claim",
  { skip: !redisUrl },
  async () => {
    const key = `siero:test:${randomUUID()}`
    await restartsAndPingsOnce(() => new RedisRaidStore(redisUrl!, key))
    const store = new RedisRaidStore(redisUrl!, key)
    try {
      assert.deepEqual(await store.list(), [])
    } finally {
      await store.close()
    }
  },
)

void test("an unreachable Redis fails promptly instead of hanging", async () => {
  const store = new RedisRaidStore("redis://127.0.0.1:1")
  const started = Date.now()
  await assert.rejects(store.list())
  assert.ok(Date.now() - started < 6000)
  await store.close()
})
