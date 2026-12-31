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
    const command = { name: "raid", location: { full: "raid.ts" } }
    client.emit(
      SubcommandPluginEvents.ChatInputSubcommandError as never,
      new Error("Unknown interaction") as never,
      { command } as never,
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

    assert.ok(lines.some((line) => line.includes("Unknown interaction")))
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
