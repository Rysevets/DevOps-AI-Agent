import { describe, expect, it } from "vitest";
import { redactSecrets } from "../src/utils/redact.js";

describe("secret redaction", () => {
  it("masks tokens and connection passwords", () => {
    expect(redactSecrets("token=abc123")).toContain("token=***");
    expect(redactSecrets("Authorization: Bearer abc.def")).toContain("Bearer ***");
    expect(redactSecrets("postgres://user:pass@localhost/db")).toContain("postgres://user:***@localhost/db");
  });
});
