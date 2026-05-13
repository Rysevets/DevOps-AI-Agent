import { createWriteStream, existsSync, mkdirSync, type WriteStream } from "node:fs";
import path from "node:path";

export type RuntimeLogger = {
  write: (message: string) => void;
  close: () => void;
};

export function ensureDir(dir: string) {
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
}

export function createLogger(logsDir: string, name: string): RuntimeLogger {
  ensureDir(logsDir);
  const stream = createWriteStream(path.join(logsDir, `${name}.log`), { flags: "a" });
  return {
    write(message: string) {
      stream.write(`[${new Date().toISOString()}] ${message.endsWith("\n") ? message : `${message}\n`}`);
    },
    close() {
      stream.end();
    }
  };
}

export function pipeLog(stream: NodeJS.ReadableStream | null, logger: RuntimeLogger, prefix = "") {
  stream?.on("data", (chunk: Buffer | string) => {
    logger.write(`${prefix}${chunk.toString()}`);
  });
}
