# Evals

Evals live in `evals/scenarios`. They cover permission classification, server audit, Docker deploy, log analysis, Git deploy, and destructive command handling.

The first automated layer is unit tests for classification and redaction. The next layer should replay scenario YAML files against a test runner that verifies expected tool decisions and approvals.
