import { Worker } from "bullmq";
import IORedis from "ioredis";
import { executeApprovedCommandJob, type ApprovedCommandJob } from "../../api/src/jobs/approvedCommandExecutor.js";
import { config } from "../../api/src/config.js";

const connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null });

const handlers: Record<string, (job: unknown) => Promise<void>> = {
  command_runner: async (job) => {
    const data = (job as { data: ApprovedCommandJob }).data;
    await executeApprovedCommandJob(data);
  },
  log_analysis: async () => undefined,
  memory_summary: async () => undefined,
  deployment: async () => undefined
};

for (const [queueName, handler] of Object.entries(handlers)) {
  new Worker(queueName, handler, { connection });
  console.log(`worker listening: ${queueName}`);
}
