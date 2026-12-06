/**
 * The Update BoardDrive workflow, as text the app can hand to GitHub.
 *
 * Vercel's Deploy button copies the public repository WITHOUT its
 * .github/workflows folder (its GitHub app may not write workflow files), so a
 * fresh install has no updater. The app offers a link that opens GitHub's
 * new-file page with this text filled in (`updaterSetupUrl` in release.ts);
 * the person only clicks Commit.
 *
 * Generated from scripts/public-export/update-boarddrive.yml, which the export
 * also writes into the public repository. updater-workflow.test.ts fails when
 * the two differ: edit the .yml, then regenerate this string from it.
 */
export const UPDATER_WORKFLOW_TEMPLATE = "# Keeps this copy of BoardDrive up to date with {{PUBLIC_REPO}}.\n#\n# Runs every Monday, and whenever you click \"Run workflow\" on this page\n# (Actions \u2192 Update BoardDrive). It replaces this repository's files with the\n# latest release and pushes one commit; Vercel sees the push and redeploys,\n# and the build brings your database up to date.\n#\n# Changes you made to files in this repository are replaced. Settings you\n# made in Vercel (environment variables, domains) are not touched.\n#\n# Files under .github/workflows are left alone: GitHub does not let a workflow\n# change workflow files. If a release changes them, the run says so and you\n# can copy them across by hand.\nname: Update BoardDrive\n\non:\n  schedule:\n    - cron: \"17 9 * * 1\"\n  workflow_dispatch:\n\npermissions:\n  contents: write\n\nconcurrency:\n  group: update-boarddrive\n  cancel-in-progress: false\n\njobs:\n  update:\n    # Never in the public repository itself.\n    if: github.repository != '{{PUBLIC_REPO}}'\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n        with:\n          fetch-depth: 1\n\n      - name: Fetch the latest release\n        run: git fetch --depth=1 https://github.com/{{PUBLIC_REPO}}.git main\n\n      - name: Replace this copy's files with it\n        run: |\n          set -euo pipefail\n          # Index and working tree become the release's tree (files it removed\n          # are removed here too)...\n          git read-tree --reset -u FETCH_HEAD\n          # ...except workflow files, which stay as they are in this copy.\n          if ! git diff --quiet HEAD FETCH_HEAD -- .github/workflows; then\n            echo \"::warning::This release changes files in .github/workflows. Copy them from https://github.com/{{PUBLIC_REPO}}/tree/main/.github/workflows by hand.\"\n          fi\n          rm -rf .github/workflows\n          git checkout HEAD -- .github/workflows\n          git add -A .github/workflows\n\n      - name: Commit and push\n        run: |\n          set -euo pipefail\n          if git diff --cached --quiet HEAD; then\n            echo \"Already up to date.\"\n            exit 0\n          fi\n          version=$(node -e 'try{process.stdout.write(require(\"./release.json\").version)}catch{process.stdout.write(\"latest\")}')\n          git config user.name \"BoardDrive updater\"\n          git config user.email \"41898282+github-actions[bot]@users.noreply.github.com\"\n          git commit -q -m \"Update BoardDrive to ${version}\"\n          git push origin HEAD:${GITHUB_REF_NAME}\n          echo \"Updated to ${version}. Vercel will redeploy from this commit.\" >> \"$GITHUB_STEP_SUMMARY\"\n";

export function updaterWorkflow(publicRepo: string): string {
  return UPDATER_WORKFLOW_TEMPLATE.replaceAll("{{PUBLIC_REPO}}", publicRepo);
}
