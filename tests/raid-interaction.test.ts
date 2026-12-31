import assert from "node:assert/strict"
import test from "node:test"
import {
  type ChatInputCommandInteraction,
  PermissionFlagsBits,
  PermissionsBitField,
  TextChannel,
} from "discord.js"
import { RaidCommand } from "../src/commands/raid.js"
import { CommandFailure } from "../src/services/commandFailure.js"

async function create(permissions: bigint, sendError?: Error) {
  const replies: string[] = []
  let sends = 0
  let deleted = false
  const ends: (() => void)[] = []
  const channel = Object.assign(
    Object.create(TextChannel.prototype) as TextChannel,
    {
      send: () => {
        sends++
        if (sendError) return Promise.reject(sendError)
        return Promise.resolve({
          react: () => Promise.resolve(),
          createReactionCollector: () => ({
            on: (event: string, listener: (...args: unknown[]) => void) => {
              if (event === "end")
                ends.push(() => {
                  listener(undefined, "shutdown")
                })
            },
            stop: () => undefined,
          }),
        })
      },
    },
  )
  const interaction = {
    deferred: false,
    replied: false,
    guild: {},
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
  await command.chatInputCreate(
    interaction as unknown as ChatInputCommandInteraction,
  )
  ends.forEach((end) => {
    end()
  })
  return { replies, sends, deleted }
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
  assert.deepEqual(result, { replies: [], sends: 1, deleted: true })
})
