import assert from "node:assert/strict"
import { test } from "node:test"
import { CommandFailure } from "../src/services/commandFailure.js"
import { replyAfterSparkMutation } from "../src/services/spark-interaction.js"
import { SparkInputError } from "../src/services/sparks.js"

void test("no-input validation replies without claiming success", async () => {
  const errors: string[] = []
  await replyAfterSparkMutation(
    async () => {
      throw new SparkInputError("Provide at least one currency amount.")
    },
    async () => {
      assert.fail("No success reply for invalid input")
    },
    async (message) => {
      errors.push(message)
    },
  )
  assert.deepEqual(errors, ["Provide at least one currency amount."])
})

void test("success reply uses only committed previous/current values", async () => {
  const committed = { previous: { crystals: 100 }, current: { crystals: 105 } }
  await replyAfterSparkMutation(
    async () => committed,
    async (result) => {
      assert.equal(result, committed)
      assert.equal(result.current.crystals - result.previous.crystals, 5)
    },
    async () => {
      assert.fail("No error reply after commit")
    },
  )
})

void test("Discord response failure after commit never claims the save failed", async () => {
  const replyFailure = new Error("Discord unavailable")
  await assert.rejects(
    replyAfterSparkMutation(
      async () => ({ committed: true }),
      async () => {
        throw replyFailure
      },
      async () => {
        assert.fail("A committed save must not be described as failed")
      },
    ),
    (error) =>
      error instanceof CommandFailure &&
      error.cause === replyFailure &&
      error.message.startsWith("Your spark was saved"),
  )
})

void test("unknown database outcome asks for progress and preserves the error", async () => {
  const databaseFailure = new Error("Connection lost during COMMIT")
  await assert.rejects(
    replyAfterSparkMutation(
      async () => {
        throw databaseFailure
      },
      async () => {
        assert.fail("Unknown commit outcome cannot claim success")
      },
      async () => {
        assert.fail("The central handler reports unexpected failures")
      },
    ),
    (error) =>
      error instanceof CommandFailure &&
      error.cause === databaseFailure &&
      error.message ===
        "I couldn’t confirm your spark update. Check /spark progress before trying again.",
  )
})
