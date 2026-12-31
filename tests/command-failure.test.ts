import assert from "node:assert/strict"
import test from "node:test"
import { container } from "@sapphire/framework"
import type { ChatInputCommandInteraction } from "discord.js"
import {
  CommandFailure,
  reportCommandFailure,
} from "../src/services/commandFailure.js"
import { RateupInputError } from "../src/services/rateupInput.js"

async function report(error: unknown, deferred: boolean, replyFails = false) {
  const logs: string[] = []
  const calls: { method: string; content: string }[] = []
  const send = (method: string) => (payload: { content: string }) => {
    calls.push({ method, content: payload.content })
    return replyFails
      ? Promise.reject(new Error("Unknown interaction"))
      : Promise.resolve()
  }
  const original = container.logger
  container.logger = {
    error: (...values: unknown[]) => logs.push(values.map(String).join(" ")),
  } as unknown as typeof container.logger
  try {
    await reportCommandFailure(
      {
        id: "1",
        commandName: "rateup",
        deferred,
        replied: false,
        isChatInputCommand: () => true,
        options: { getSubcommand: () => "set" },
        reply: send("reply"),
        editReply: send("editReply"),
      } as unknown as ChatInputCommandInteraction,
      error,
    )
  } finally {
    container.logger = original
  }
  return { logs, calls }
}

void test("unexpected failures hide internals and share an ID with the log", async () => {
  const { logs, calls } = await report(new Error("password=secret"), false)
  assert.equal(calls[0].method, "reply")
  assert.doesNotMatch(calls[0].content, /secret/)
  const id = /`([\da-f]{8})`/.exec(calls[0].content)?.[1]
  assert.ok(id && logs[0].includes(id))
})
void test("specific failure messages reach the deferred reply", async () => {
  const { calls } = await report(new CommandFailure("Rates were saved."), true)
  assert.equal(calls[0].method, "editReply")
  assert.match(calls[0].content, /^Rates were saved\.\nError ID/)
})
void test("invalid input is explained without being logged as a failure", async () => {
  const input = new RateupInputError("Rate 1 is missing.")
  for (const error of [input, new CommandFailure("No", { cause: input })]) {
    const { logs, calls } = await report(error, true)
    assert.equal(calls[0].content, "Rate 1 is missing.")
    assert.deepEqual(logs, [])
  }
})
void test("a failed notification is logged and never rejects", async () => {
  const { logs } = await report(new Error("first"), true, true)
  assert.equal(logs.length, 2)
  assert.match(logs[1], /could not notify the user/)
})
