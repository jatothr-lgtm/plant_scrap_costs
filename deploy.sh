#!/usr/bin/env bash
# Pre-flight checks, then a production deploy with the Vercel CLI.
# The usual route is simpler: connect the GitHub repo in Vercel and merge to
# main. See docs/DEPLOY.md. Environment variables must already be set in Vercel.
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

say "1/3  Lint, typecheck, build"
npm ci
npm run lint
npm run typecheck
npm run build

say "2/3  Link the Vercel project (skipped if already linked)"
[ -f .vercel/project.json ] || npx vercel link

say "3/3  Deploy to production"
npx vercel --prod
