import { randomBytes } from "node:crypto";

export const DESKTOP_HOST = "127.0.0.1";

export function createLocalAuthToken() {
  return randomBytes(32).toString("base64url");
}

export function assertDesktopHost(host: string) {
  if (host !== DESKTOP_HOST) {
    throw new Error(`Desktop API must bind to ${DESKTOP_HOST}; refused host ${host}`);
  }
}
