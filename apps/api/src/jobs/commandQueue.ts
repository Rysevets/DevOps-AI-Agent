import { Queue } from "bullmq";
import IORedis from "ioredis";
import { config } from "../config.js";
import type { ApprovedCommandJob } from "./approvedCommandExecutor.js";

let queue: Queue<ApprovedCommandJob> | null | undefined;

export async function enqueueApprovedCommand(job: ApprovedCommandJob) {
  const commandQueue = getCommandQueue();
  if (!commandQueue) return false;
  try {
    await commandQueue.add("approved-command", job, {
      jobId: job.commandRunId,
      attempts: 1,
      removeOnComplete: { age: 24 * 60 * 60, count: 1000 },
      removeOnFail: { age: 7 * 24 * 60 * 60, count: 1000 }
    });
    return true;
  } catch {
    return false;
  }
}

function getCommandQueue() {
  if (queue !== undefined) return queue;
  if (process.env.COMMAND_QUEUE_MODE === "inline") {
    queue = null;
    return queue;
  }
  try {
    const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null, lazyConnect: true });
    queue = new Queue<ApprovedCommandJob>("command_runner", { connection });
  } catch {
    queue = null;
  }
  return queue;
}
