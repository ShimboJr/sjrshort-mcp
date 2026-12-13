# Publishing `@sjrshort/mcp` to npm (Public Repo + Provenance + 2FA)

This package is published from a dedicated **public** GitHub repository (`ShimboJr/sjrshort-mcp`) using GitHub Actions with **npm Sigstore provenance** (`--provenance`, backed by GitHub OIDC `id-token: write`) and **2FA enforced** on npm — while the main `ShimboJr/SJrShort` SaaS repository stays **100% private**.

---

## 1. One-Time Setup (npm Trusted Publishing + Public GitHub Repo)

1. **Public GitHub repository:** `ShimboJr/sjrshort-mcp` (**Public**, required by npm for Sigstore provenance & Trusted Publishing).
2. **GitHub Environment on `ShimboJr/sjrshort-mcp`:**
   - `Settings → Environments → New environment` → Name: `npm-release` (with yourself under **Required reviewers**).
3. **npm Trusted Publisher (OIDC — zero static tokens):**
   - Open https://www.npmjs.com/package/@sjrshort/mcp/access → **Trusted Publisher** → **GitHub Actions**:
     - Organization or user: `ShimboJr`
     - Repository: `sjrshort-mcp`
     - Workflow filename: `publish.yml`
     - Environment name: `npm-release`
     - Allowed actions: `Allow npm publish`
   - Under **Publishing access**, select **Require two-factor authentication and disallow bypass 2fa tokens (recommended)**.
   - No `NPM_TOKEN` or `NODE_AUTH_TOKEN` secret is needed in GitHub Actions (delete any initial bootstrap token once Trusted Publishing is active).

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
1. Set up Node 24 + `npm@latest` (npm CLI ≥ 11.5.1 for OIDC Trusted Publishing), without `registry-url` or `NODE_AUTH_TOKEN`.
2. Run `pnpm typecheck`, `pnpm build`, `pnpm test`, and `pnpm smoke`.
3. Verify the git tag (`vX.Y.Z`) matches `package.json` version (`X.Y.Z`).
4. Run `npm publish --provenance --access public` with `id-token: write`, authenticating purely via GitHub OIDC Trusted Publishing and attaching a verified Sigstore provenance badge.

---

## 4. Post-Publish Smoke Verification

```powershell
npm view @sjrshort/mcp version dist.attestations
npx -y @sjrshort/mcp --version
```
