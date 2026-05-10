const SECRET_PATTERNS = [
  /(Authorization:\s*Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi,
  /(api[_-]?key|token|password|passwd|secret)(=|:)\s*['"]?([^'"\s]+)/gi,
  /(postgres|mysql|redis):\/\/([^:\s]+):([^@\s]+)@/gi,
  /-----BEGIN [A-Z ]+PRIVATE KEY-----[\s\S]*?-----END [A-Z ]+PRIVATE KEY-----/g
];

export function redactSecrets(input: string): string {
  return SECRET_PATTERNS.reduce((value, pattern) => {
    if (pattern.source.startsWith("(postgres")) {
      return value.replace(pattern, "$1://$2:***@");
    }
    if (pattern.source.startsWith("(Bearer")) {
      return value.replace(pattern, "$1***");
    }
    if (pattern.source.startsWith("(Authorization")) {
      return value.replace(pattern, "$1***");
    }
    if (pattern.source.startsWith("-----BEGIN")) {
      return value.replace(pattern, "[REDACTED_PRIVATE_KEY]");
    }
    return value.replace(pattern, "$1$2***");
  }, input);
}
