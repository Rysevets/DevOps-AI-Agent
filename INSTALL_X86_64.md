# DevOps AI Agent: Linux x86_64 Install Notes

This project currently ships Linux desktop packages for **x86_64/amd64**.

Use the release branch from the deployment guide:

```bash
git clone --branch devops-agent-release-docs-2026-05-13 --single-branch \
  https://github.com/Rysevets/DevOps-AI-Agent.git
cd DevOps-AI-Agent
```

Do not use a plain `git clone` until the release branch is merged into the repository default branch. A plain clone checks out `main`, which may not contain the desktop runtime used by the guide.

## Source Install

Requirements:

- Linux x86_64/amd64
- Node.js 20.11+
- npm 10+
- Docker Engine and Docker Compose plugin

Run:

```bash
cp .env.example .env
npm install
docker compose up -d postgres redis
npm run db:migrate
npm run dev:api
npm run dev -w @devops-agent/worker
npm run dev:web
```

Open:

```text
http://localhost:3000
```

## Desktop Package Build For Linux x86_64

Build AppImage and deb packages explicitly for x64:

```bash
npm run desktop:dist:linux:x64
```

Expected artifacts:

```text
apps/desktop/dist-packages/DevOps-Agent-0.1.0-linux-x64.AppImage
apps/desktop/dist-packages/DevOps-Agent-0.1.0-linux-amd64.deb
```

Depending on electron-builder normalization, the deb package may use `x64` in the filename but must report `Architecture: amd64`.

Check:

```bash
file apps/desktop/dist-packages/*.AppImage
dpkg-deb -f apps/desktop/dist-packages/*.deb Architecture Package Version
```

Expected:

```text
ELF 64-bit ... x86-64
Architecture: amd64
Package: devops-agent
```

## Install The deb Package

```bash
sudo apt install ./apps/desktop/dist-packages/DevOps-Agent-0.1.0-linux-amd64.deb
```

If the filename uses `x64`, adjust the command:

```bash
sudo apt install ./apps/desktop/dist-packages/DevOps-Agent-0.1.0-linux-x64.deb
```

## Common x86_64 Problems

### Wrong branch

Symptom: desktop files or scripts are missing.

Fix:

```bash
git branch --show-current
git switch devops-agent-release-docs-2026-05-13
```

### Wrong CPU architecture

Check:

```bash
uname -m
dpkg --print-architecture
```

Supported values for this package:

```text
uname -m: x86_64
dpkg architecture: amd64
```

The current desktop package is not built for 32-bit i386.

### Missing desktop dependencies

Install common Electron runtime dependencies:

```bash
sudo apt-get update
sudo apt-get install -y libgtk-3-0 libnotify4 libnss3 libxss1 libxtst6 xdg-utils libatspi2.0-0 libuuid1 libsecret-1-0
```
