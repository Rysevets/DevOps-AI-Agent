#!/usr/bin/env sh
set -eu
psql "$DATABASE_URL" -f packages/database/migrations/001_init.sql
