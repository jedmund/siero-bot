import { CommandFailure } from "./commandFailure.js"
import { SparkInputError, SparkOverflowError } from "./sparks.js"

/** A response failure after commit must never be reported as a failed save. */
export async function replyAfterSparkMutation<T>(
  save: () => Promise<T>,
  replySuccess: (committed: T) => Promise<void>,
  replyError: (message: string) => Promise<void>,
): Promise<void> {
  let committed: T
  try {
    committed = await save()
  } catch (error) {
    if (
      error instanceof SparkInputError ||
      error instanceof SparkOverflowError
    ) {
      await replyError(error.message)
      return
    }
    throw new CommandFailure(
      "I couldn’t confirm your spark update. Check /spark progress before trying again.",
      { cause: error },
    )
  }
  try {
    await replySuccess(committed)
  } catch (error) {
    throw new CommandFailure(
      "Your spark was saved, but I couldn’t show the result. Check /spark progress.",
      { cause: error },
    )
  }
}
