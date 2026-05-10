#!/usr/bin/env sh
set -eu
cp -n .env.example .env || true
npm install
docker compose up -d postgres redis
npm run db:migrate
echo "Run npm run dev:api and npm run dev:web"
