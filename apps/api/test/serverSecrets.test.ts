import { afterEach, describe, expect, it } from "vitest";
import { serverSecretStoreConfigured } from "../src/memory/serverSecrets.js";

const originalSalt = process.env.AUDIT_SECRET_SALT;
const originalToken = process.env.LOCAL_AUTH_TOKEN;
const originalServerSecretKey = process.env.SERVER_SECRET_KEY;

afterEach(() => {
  if (originalSalt === undefined) delete process.env.AUDIT_SECRET_SALT;
  else process.env.AUDIT_SECRET_SALT = originalSalt;
  if (originalToken === undefined) delete process.env.LOCAL_AUTH_TOKEN;
  else process.env.LOCAL_AUTH_TOKEN = originalToken;
  if (originalServerSecretKey === undefined) delete process.env.SERVER_SECRET_KEY;
  else process.env.SERVER_SECRET_KEY = originalServerSecretKey;
});

describe("server secret store configuration", () => {
  it("requires explicit secret material before encrypted secrets can be saved", () => {
    delete process.env.SERVER_SECRET_KEY;
    delete process.env.AUDIT_SECRET_SALT;
    delete process.env.LOCAL_AUTH_TOKEN;
    expect(serverSecretStoreConfigured()).toBe(false);

    process.env.LOCAL_AUTH_TOKEN = "desktop-local-token";
    expect(serverSecretStoreConfigured()).toBe(true);
  });

  it("accepts dedicated server secret key for desktop runtime", () => {
    delete process.env.AUDIT_SECRET_SALT;
    delete process.env.LOCAL_AUTH_TOKEN;
    process.env.SERVER_SECRET_KEY = "desktop-secret-key";
    expect(serverSecretStoreConfigured()).toBe(true);
  });
});
