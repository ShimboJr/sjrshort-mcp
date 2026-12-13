# Publishing `@sjrshort/mcp` to npm (Public Repo + Provenance + 2FA)

This package is published from a dedicated **public** GitHub repository (`ShimboJr/sjrshort-mcp`) using GitHub Actions with **npm Sigstore provenance** (`--provenance`, backed by GitHub OIDC `id-token: write`) and **2FA enforced** on npm — while the main `ShimboJr/SJrShort` SaaS repository stays **100% private**.

---

## 1. One-Time Setup (npm + Public GitHub Repo)

1. **Create the public GitHub repository:**
   - Go to https://github.com/new
   - Repository name: `sjrshort-mcp`
   - Visibility: **Public** (required by npm for Sigstore provenance attestations)
   - Leave it empty (no README/license/gitignore — the export script provides all of them).
2. **Enable 2FA on npm** (`Settings → Two-Factor Authentication → Authorization and publishing`) and create the free **`sjrshort`** organization at https://www.npmjs.com/org/create.
3. **Create a Granular Access Token on npm:**
   - Name: `github-actions-sjrshort-mcp`
   - Check **Bypass two-factor authentication (2FA)** (for initial CI publish)
   - Packages and scopes: **Read and write (publish and stage)** → **Only select packages and scopes** → `@sjrshort`
   - Organizations: **No access**, Expiration: **90 days**.
4. **Configure GitHub Secrets & Environment on `ShimboJr/sjrshort-mcp`:**
   - `Settings → Secrets and variables → Actions → New repository secret`:
     - Name: `NPM_TOKEN` → paste your `npm_...` token.
   - `Settings → Environments → New environment`:
     - Name: `npm-release` (add yourself under **Required reviewers** for manual approval).

---

## 2. Export & Sync `packages/mcp` to the Public Repo

From the `SJr URL Shortener` monorepo root:

```powershell
# 1. Verify locally first
pnpm mcp:typecheck
pnpm mcp:build
pnpm mcp:test
pnpm mcp:smoke

# 2. Export ONLY the clean MIT package + standalone workflows to ../sjrshort-mcp
node packages/mcp/scripts/export-public-repo.mjs
```

### First-time push to `ShimboJr/sjrshort-mcp`:
```powershell
cd ..\sjrshort-mcp
git init -b main
pnpm install
git add .
git commit -m "feat: initial release of @sjrshort/mcp v0.1.0"
git remote add origin https://github.com/ShimboJr/sjrshort-mcp.git
git push -u origin main
```

---

## 3. Release via GitHub Actions (with Provenance)

Tag and push `v0.1.0` inside `..\sjrshort-mcp`:

```powershell
cd ..\sjrshort-mcp
git tag v0.1.0
git push origin v0.1.0
```

GitHub Actions (`.github/workflows/publish.yml`) will:
1. Run `pnpm typecheck`, `pnpm build`, `pnpm test`, and `pnpm smoke`.
2. Verify the git tag (`v0.1.0`) matches `package.json` version (`0.1.0`).
3. Run `npm publish --provenance --access public` with `id-token: write`, attaching a verified Sigstore provenance badge linking the npm package to the exact public commit and workflow run.

> **Upgrade to tokenless Trusted Publishing (OIDC) right after v0.1.0 is live:**
> Once `@sjrshort/mcp` appears on npmjs.com, open its package **Settings → Publishing access → Trusted Publishers**, add `ShimboJr/sjrshort-mcp` with workflow `publish.yml` and environment `npm-release`. You can then delete `NPM_TOKEN` altogether before npm's Jan 2027 2FA-bypass restriction!

---

## 4. Post-Publish Smoke Verification

```powershell
npm view @sjrshort/mcp version dist.attestations
npx -y @sjrshort/mcp --version
```
