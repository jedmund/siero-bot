import assert from "node:assert/strict"
import test from "node:test"
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
} from "discord.js"
import { RaidCommand } from "../src/commands/raid.js"
import { raidTracker } from "../src/services/raidTracker.js"
import type { RaidSignup } from "../src/services/raidStore.js"
import { CommandFailure } from "../src/services/commandFailure.js"

async function create(permissions: bigint, sendError?: Error) {
  const replies: string[] = []
  let sends = 0
  let reactions = 0
  const tracked: RaidSignup[] = []
  const add = raidTracker.add.bind(raidTracker)
  raidTracker.add = (raid) => {
    tracked.push(raid)
    return Promise.resolve()
  }
  let deleted = false
  const channel = Object.assign(
    Object.create(TextChannel.prototype) as TextChannel,
    {
      send: () => {
        sends++
        if (sendError) return Promise.reject(sendError)
        return Promise.resolve({
          id: "99",
          react: () => {
            reactions++
            return Promise.resolve()
          },
        })
      },
    },
  )
  const interaction = {
    deferred: false,
    replied: false,
    guild: { id: "10" },
    channel,
    channelId: "1",
    appPermissions: new PermissionsBitField(permissions),
    options: {
      getString: () => "destruction_incarnate",
      getInteger: (name: string) => (name === "hours" ? 12 : null),
    },
    deferReply: () => Promise.resolve(),
    editReply: (content: string) => {
      replies.push(content)
      return Promise.resolve()
    },
    deleteReply: () => {
      deleted = true
      return Promise.resolve()
    },
  }
  const command = Object.create(RaidCommand.prototype) as RaidCommand
  try {
    await command.chatInputCreate(
      interaction as unknown as ChatInputCommandInteraction,
    )
  } finally {
    raidTracker.add = add
  }
  return { replies, sends, deleted, reactions, tracked }
}

const allowed =
  PermissionFlagsBits.ViewChannel |
  PermissionFlagsBits.SendMessages |
  PermissionFlagsBits.EmbedLinks |
  PermissionFlagsBits.AddReactions |
  PermissionFlagsBits.ReadMessageHistory

void test("raid names missing channel permissions without posting", async () => {
  const result = await create(allowed & ~PermissionFlagsBits.SendMessages)
  assert.equal(result.sends, 0)
  assert.match(result.replies[0], /permissions: Send Messages\.$/)
})
void test("raid passes a failed post to the central failure handler", async () => {
  const cause = new Error("Missing Access")
  await assert.rejects(
    create(allowed, cause),
    (error) => error instanceof CommandFailure && error.cause === cause,
  )
})
void test("raid clears the deferral after a twelve-hour signup is set up", async () => {
  const result = await create(allowed)
  assert.equal(result.sends, 1)
  assert.equal(result.reactions, 6)
  assert.equal(result.deleted, true)
  assert.equal(result.tracked[0].messageId, "99")
  const wait = result.tracked[0].endsAt - Date.now()
  assert.ok(wait > 11.9 * 3_600_000 && wait <= 12 * 3_600_000)
})
