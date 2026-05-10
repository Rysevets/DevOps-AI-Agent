import type { ToolCallRequest, ToolCallResult } from "@devops-agent/shared";

export class CicdTool {
  name = "cicd_generator";
  description = "Generates Jenkinsfile, GitHub Actions, GitLab CI, and Docker Compose pipeline templates.";

  async execute(request: ToolCallRequest): Promise<ToolCallResult> {
    const stack = String(request.input.stack ?? "node");
    if (request.action === "generate_jenkinsfile") return ok(jenkinsfile(stack));
    if (request.action === "generate_github_actions") return ok(githubActions(stack));
    if (request.action === "generate_gitlab_ci") return ok(gitlabCi());
    if (request.action === "generate_docker_compose") return ok(compose());
    return { ok: false, status: "blocked", risk: "READ_ONLY", error: `Unsupported CI/CD action: ${request.action}` };
  }
}

function ok(output: string): ToolCallResult {
  return { ok: true, status: "executed", risk: "READ_ONLY", output };
}

function jenkinsfile(stack: string) {
  const install = stack === "node" ? "npm ci" : "echo install";
  const test = stack === "node" ? "npm test" : "echo test";
  return `pipeline {
  agent any
  options { timestamps(); disableConcurrentBuilds() }
  environment {
    COMPOSE_FILE = 'docker-compose.yml'
    COMPOSE_PROJECT_NAME = 'devops-agent-app'
    HEALTH_URL = 'http://localhost:3000/health'
  }
  stages {
    stage('Install') { steps { sh '${install}' } }
    stage('Test') { steps { sh '${test}' } }
    stage('Build Image') { steps { sh 'docker build -t $JOB_NAME:$BUILD_NUMBER .' } }
    stage('Deploy') {
      when { branch 'main' }
      input { message 'Deploy to production?' }
      steps {
        sh 'test -f "$COMPOSE_FILE"'
        sh 'docker compose -f "$COMPOSE_FILE" --project-directory "$WORKSPACE" -p "$COMPOSE_PROJECT_NAME" up -d'
      }
    }
    stage('Verify') {
      when { branch 'main' }
      steps {
        sh 'docker compose -f "$COMPOSE_FILE" --project-directory "$WORKSPACE" -p "$COMPOSE_PROJECT_NAME" ps'
        sh 'curl -fsS --max-time 10 "$HEALTH_URL"'
      }
    }
  }
  post {
    failure {
      echo 'Deployment failed. Rollback command: docker compose -f "$COMPOSE_FILE" --project-directory "$WORKSPACE" -p "$COMPOSE_PROJECT_NAME" down --remove-orphans'
    }
  }
}`;
}

function githubActions(stack: string) {
  const setupNode = stack === "node" ? "\n      - uses: actions/setup-node@v4\n        with: { node-version: 20, cache: npm }" : "";
  return `name: ci
on: [push, pull_request]
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4${setupNode}
      - run: npm ci
      - run: npm test
      - run: docker build -t app:\${{ github.sha }} .`;
}

function gitlabCi() {
  return `stages: [test, build, deploy]
test:
  image: node:20
  stage: test
  script: [npm ci, npm test]
build:
  stage: build
  script: [docker build -t "$CI_REGISTRY_IMAGE:$CI_COMMIT_SHA" .]
deploy:
  stage: deploy
  when: manual
  variables:
    COMPOSE_FILE: docker-compose.yml
    COMPOSE_PROJECT_NAME: devops-agent-app
    HEALTH_URL: http://localhost:3000/health
  script:
    - test -f "$COMPOSE_FILE"
    - docker compose -f "$COMPOSE_FILE" --project-directory "$CI_PROJECT_DIR" -p "$COMPOSE_PROJECT_NAME" up -d
    - docker compose -f "$COMPOSE_FILE" --project-directory "$CI_PROJECT_DIR" -p "$COMPOSE_PROJECT_NAME" ps
    - curl -fsS --max-time 10 "$HEALTH_URL"`;
}

function compose() {
  return `services:
  app:
    build: .
    env_file: .env
    ports: ["3000:3000"]
    restart: unless-stopped
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://localhost:3000/health"]
      interval: 30s
      timeout: 5s
      retries: 3`;
}
