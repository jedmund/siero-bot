import "@sapphire/plugin-subcommands/register"
import assert from "node:assert/strict"
import { fileURLToPath } from "node:url"
import test from "node:test"
import { Events, SapphireClient, container } from "@sapphire/framework"
import { SubcommandPluginEvents } from "@sapphire/plugin-subcommands"
import { readFile } from "node:fs/promises"

void test("failed and unhandled commands are logged", async () => {
  const entry = await readFile(
    new URL("../src/index.ts", import.meta.url),
    "utf8",
  )
  assert.match(entry, /^import "@sapphire\/plugin-subcommands\/register"$/m)

  const lines: string[] = []
  const record = (...values: unknown[]) => {
    lines.push(values.map(String).join(" "))
  }
  const client = new SapphireClient({ intents: [], baseUserDirectory: null })
  container.logger.info = record
  container.logger.warn = record
  container.logger.error = record
  const listeners = container.stores.get("listeners")
  listeners.registerPath(
    fileURLToPath(new URL("../src/listeners", import.meta.url)),
  )
  await listeners.loadAll()

  try {
    const replies: string[] = []
    const failed = {
      id: "1",
      commandName: "raid",
      guildId: "10",
      channelId: "11",
      deferred: true,
      isChatInputCommand: () => true,
      options: { getSubcommand: () => "create" },
      editReply: ({ content }: { content: string }) => {
        replies.push(content)
        return Promise.resolve()
      },
    }
    client.emit(
      SubcommandPluginEvents.ChatInputSubcommandError as never,
      new Error("Unknown interaction") as never,
      { interaction: failed } as never,
    )
    client.emit(
      Events.ChatInputCommandError as never,
      new Error("Second failure") as never,
      { interaction: failed } as never,
    )
    client.emit(
      Events.UnknownChatInputCommand as never,
      {
        interaction: { id: "2" },
        context: { commandId: "1", commandName: "gone" },
      } as never,
    )
    const interaction = {
      id: "3",
      commandId: "4",
      commandName: "gacha",
      createdTimestamp: Date.now() - 5000,
      options: { getSubcommand: () => "ten" },
      isChatInputCommand: () => true,
      isButton: () => false,
    }
    client.emit(Events.InteractionCreate as never, interaction as never)
    await new Promise((resolve) => setImmediate(resolve))

    // Exactly one line each proves the built-in listeners were replaced.
    for (const [index, message] of [
      "Unknown interaction",
      "Second failure",
    ].entries()) {
      const logged = lines.filter((line) => line.includes(message))
      assert.equal(logged.length, 1)
      const id = /Error ID: `([\da-f]{8})`/.exec(replies[index])?.[1]
      assert.ok(
        id && logged[0].startsWith(`Command failure ${id}: /raid create`),
      )
    }
    assert.ok(lines.some((line) => line.includes("No handler for /gone")))
    assert.ok(
      lines.some((line) =>
        /Received \/gacha ten interaction=3 age=5\d{3}ms/.test(line),
      ),
    )
  } finally {
    await client.destroy()
  }
})
