import type { PolicyDecision, RiskLevel } from "@devops-agent/shared";
import { isIP } from "node:net";

export interface SecurityPolicy {
  allowNetworkTargets: string[];
  blockedCommands: RegExp[];
}

export const defaultPolicy: SecurityPolicy = {
  allowNetworkTargets: ["localhost", "127.0.0.1", "::1", "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"],
  blockedCommands: [
    /\b(exploit|bruteforce|credential[_-]?dump|token[_-]?dump)\b/i,
    /\bnmap\b.*\b(0\.0\.0\.0\/0|\/0|\/1|\/2|\/3|\/4|\/5|\/6|\/7)\b/i
  ]
};

export function evaluatePolicy(risk: RiskLevel, command: string, policy = defaultPolicy): PolicyDecision {
  if (policy.blockedCommands.some((rule) => rule.test(command))) {
    return { allowed: false, reason: "Command matches blocked dangerous policy", requiresApproval: false, requiresStrongApproval: false, masked: false };
  }
  if (risk === "DANGEROUS") {
    return { allowed: false, reason: "Dangerous operations are blocked by default policy", requiresApproval: false, requiresStrongApproval: false, masked: false };
  }
  if (risk === "SECRET_ACCESS") {
    return { allowed: true, reason: "Sensitive data access requires masking and approval", requiresApproval: true, requiresStrongApproval: true, masked: true };
  }
  if (risk === "NETWORK_SCAN") {
    const allowed = isAllowlistedScan(command, policy.allowNetworkTargets);
    return {
      allowed,
      reason: allowed ? "Network scan target is inside allowlist" : "Network scan target is outside allowlist",
      requiresApproval: true,
      requiresStrongApproval: true,
      masked: false
    };
  }
  if (risk === "READ_ONLY") {
    return { allowed: true, reason: "Read-only action", requiresApproval: false, requiresStrongApproval: false, masked: false };
  }
  return {
    allowed: true,
    reason: risk === "DESTRUCTIVE" ? "Destructive action requires explicit confirmation" : "State-changing action requires operator approval",
    requiresApproval: true,
    requiresStrongApproval: risk === "DESTRUCTIVE",
    masked: false
  };
}

function isAllowlistedScan(command: string, allowlist: string[]) {
  const tokens = command.split(/\s+/).map((token) => token.replace(/[,'"]/g, ""));
  return tokens.some((token) => allowlist.some((allowed) => matchesTarget(token, allowed)));
}

function matchesTarget(target: string, allowed: string) {
  if (target === allowed || target.includes(allowed)) return true;
  if (!allowed.includes("/") || isIP(target) !== 4) return false;
  const [range, bitsText] = allowed.split("/");
  if (!range || !bitsText || isIP(range) !== 4) return false;
  const bits = Number(bitsText);
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipv4ToInt(target) & mask) === (ipv4ToInt(range) & mask);
}

function ipv4ToInt(ip: string) {
  return ip.split(".").reduce((acc, part) => ((acc << 8) + Number(part)) >>> 0, 0);
}
