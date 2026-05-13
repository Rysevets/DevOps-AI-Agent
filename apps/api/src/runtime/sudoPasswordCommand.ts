export function commandNeedsSudo(command: string) {
  return /\b__devops_sudo\b/.test(command) || /(^|[;&|]\s*|\$\(\s*|\bif\s+|\bthen\s+|\bdo\s+|\bwhile\s+)sudo(\s|$)/m.test(command);
}

export function rewriteSudoInvocations(command: string) {
  return command.replace(/(^|[;&|]\s*|\$\(\s*|\bif\s+|\bthen\s+|\bdo\s+|\bwhile\s+)sudo(?=\s)/gm, "$1__devops_sudo");
}

export function withSudoPasswordFunction(command: string) {
  const commandWithSudoHelper = rewriteSudoInvocations(command);
  return [
    "read -r __DEVOPS_SUDO_PASSWORD",
    "__devops_sudo() { printf '%s\\n' \"$__DEVOPS_SUDO_PASSWORD\" | command sudo -S -p '' \"$@\"; }",
    "__devops_sudo -v",
    commandWithSudoHelper
  ].join("\n");
}
