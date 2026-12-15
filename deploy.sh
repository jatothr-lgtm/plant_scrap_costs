#!/usr/bin/env bash
# One-shot setup: GitHub repo -> push -> Vercel link.
# Run from inside the cloned repo. Safe to re-run; each step is skipped if already done.
set -euo pipefail

OWNER="${OWNER:-jatothr-lgtm}"
REPO="${REPO:-scrap-expense-tracker}"

say() { printf '\n\033[1m==> %s\033[0m\n' "$*"; }

say "1/4  Checking prerequisites"
command -v git >/dev/null || { echo "git is not installed"; exit 1; }
command -v gh  >/dev/null || { echo "GitHub CLI not found. Install it from https://cli.github.com, or create the repo by hand at https://github.com/new and skip to step 3."; exit 1; }
gh auth status >/dev/null 2>&1 || { echo "Not signed in to GitHub. Run: gh auth login"; exit 1; }
echo "ok"

say "2/4  Creating the repository (private)"
if gh repo view "$OWNER/$REPO" >/dev/null 2>&1; then
  echo "$OWNER/$REPO already exists, reusing it"
else
  gh repo create "$OWNER/$REPO" --private \
    --description "Multi-plant scrap sale and petty expense ledger with mandatory invoice proof, OCR extraction and a Purchase Order gate"
  echo "created"
fi

say "3/4  Pushing the code"
git remote remove origin 2>/dev/null || true
git remote add origin "https://github.com/$OWNER/$REPO.git"
git push -u origin main
echo "pushed"

say "4/4  Linking Vercel"
if command -v vercel >/dev/null || command -v npx >/dev/null; then
  echo "Run these two commands to finish:"
  echo "    npx vercel link --project scrap-expense-tracker"
  echo "    npx vercel --prod"
  echo
  echo "Or link the repo in the dashboard: Project -> Settings -> Git"
else
  echo "Link the repo in the Vercel dashboard: Project -> Settings -> Git"
fi

say "Done"
echo "Repository: https://github.com/$OWNER/$REPO"
echo "Next: create the Supabase project, then follow docs/DEPLOY.md"
