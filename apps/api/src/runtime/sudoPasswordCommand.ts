export function commandNeedsSudo(command: string) {
  return /(^|[;&|]\s*)sudo(\s|$)/.test(command);
}

export function withSudoPasswordFunction(command: string) {
  return [
    "read -r __DEVOPS_SUDO_PASSWORD",
    "sudo() { printf '%s\\n' \"$__DEVOPS_SUDO_PASSWORD\" | command sudo -S -p '' \"$@\"; }",
    `sudo -v && ${command}`
  ].join("\n");
}
