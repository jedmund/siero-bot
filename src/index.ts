import "dotenv/config"
// Installs the listeners that log errors thrown by subcommand handlers.
import "@sapphire/plugin-subcommands/register"
import { LogLevel, SapphireClient } from "@sapphire/framework"
import { Events, GatewayIntentBits, Partials } from "discord.js"
import { Client } from "./services/connection.js"
import { catalogueCache } from "./services/cache.js"
import { validateConfiguration } from "./services/config.js"
import { checkRateupSchema } from "./services/readiness.js"
import { runtime } from "./services/lifecycle.js"
import { raidTracker } from "./services/raidTracker.js"

const sapphire = new SapphireClient({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.GuildMessageReactions],
  // Deliver reactions on signups that are no longer in, or never entered, the cache.
  partials: [Partials.Message, Partials.Reaction, Partials.User],
  logger: { level: LogLevel.Debug },
})
let shutdownPromise: Promise<void> | undefined
function shutdown() {
  return shutdownPromise ??= (async () => {
    await runtime.shutdown()
    await raidTracker.stop()
    await catalogueCache.close()
    await sapphire.destroy()
    await Client.destroy()
  })()
}
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void shutdown().catch(error => { console.error("Shutdown failed", error); process.exitCode = 1 }) })
try {
  validateConfiguration(process.env)
  await checkRateupSchema(Client)
  await catalogueCache.load()
  runtime.assertAccepting()
  catalogueCache.startRefresh()
  sapphire.once(Events.ClientReady, client => { runtime.background(raidTracker.start(client), "Could not resume raids") })
  await sapphire.login(process.env.DISCORD_TOKEN)
} catch (error) {
  console.error("Startup failed", error)
  process.exitCode = 1
  await shutdown()
}
