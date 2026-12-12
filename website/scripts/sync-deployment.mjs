#!/usr/bin/env node
// Writes src/config/deployment.json from the deployment records at the repo root:
//
//   dependencies/centrifuge-protocol-*/deployments/sepolia-<id>/{pool,protocol}.json   the Centrifuge pool
//   deployments/sepolia-<id>/confidential-vault.json                                    cUSDC, cShare, batchers
//   broadcast/ConfidentialVault.s.sol/11155111/deploy-latest.json                       the block they deployed at
//
// DEPLOYMENT_ID picks the deployment (default nico2), as in script/sepolia. Run it after
// `script/sepolia/forge.sh ... deploy(...)`, then rebuild the app: `npm run sync`.
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const id = process.env.DEPLOYMENT_ID || "nico2";
const SEPOLIA = 11155111;

const readJson = (path) => (existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined);

// The Centrifuge checkout the contracts build against, as remappings.txt names it: an older checkout soldeer left in
// dependencies/ may hold an older record of the same deployment
const remapped = readFileSync(join(root, "remappings.txt"), "utf8").match(/^centrifuge-protocol\/=dependencies\/([^/\s]+)\//m)?.[1];
const centrifugeDir = (remapped ? [remapped] : readdirSync(join(root, "dependencies")))
  .filter((d) => d.startsWith("centrifuge-protocol-"))
  .map((d) => join(root, "dependencies", d, "deployments", `sepolia-${id}`))
  .find((d) => existsSync(d));
if (!centrifugeDir) throw new Error(`No Centrifuge deployment sepolia-${id}: run \`forge soldeer install\` at the repo root`);

const pool = readJson(join(centrifugeDir, "pool.json"));
const protocol = readJson(join(centrifugeDir, "protocol.json"));
const vault = readJson(join(root, "deployments", `sepolia-${id}`, "confidential-vault.json"));
const broadcast = readJson(join(root, "broadcast", "ConfidentialVault.s.sol", String(SEPOLIA), "deploy-latest.json"));

const deployBlocks = (broadcast?.receipts ?? []).map((r) => Number(BigInt(r.blockNumber)));
const contract = (name) => protocol.contracts[name].address;

const deployment = {
  chainId: SEPOLIA,
  deploymentId: id,
  centrifugeId: protocol.centrifugeId,
  poolId: pool.poolId,
  // ShareClassId is a bytes16: the record stores it left-aligned in 32 bytes
  shareClassId: pool.shareClassId.slice(0, 34),
  assetId: pool.assetId,
  usdc: pool.usdc,
  vault: pool.vault,
  shareToken: pool.shareToken,
  poolManager: pool.manager,
  hub: contract("hub"),
  hubRegistry: contract("hubRegistry"),
  batchRequestManager: contract("batchRequestManager"),
  shareClassManager: contract("shareClassManager"),
  cUSDC: vault?.cUSDC ?? null,
  cShare: vault?.cShare ?? null,
  depositBatcher: vault?.depositBatcher ?? null,
  redeemBatcher: vault?.redeemBatcher ?? null,
  minBatchAge: vault?.minBatchAge ?? null,
  callbackDeadline: vault?.callbackDeadline ?? null,
  deployBlock: deployBlocks.length ? Math.min(...deployBlocks) : null,
};

const target = join(root, "website", "src", "config", "deployment.json");
writeFileSync(target, `${JSON.stringify(deployment, null, 2)}\n`);
console.log(`Wrote ${target}`);
if (!vault) {
  console.warn(
    `No deployments/sepolia-${id}/confidential-vault.json yet: deploy the vault (script/sepolia/README.md), ` +
      "or set the VITE_* addresses in website/.env.local",
  );
}
