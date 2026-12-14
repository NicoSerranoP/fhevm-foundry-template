# Zama - Centrifuge Integration

## Overview

- Link to app: [Zama Confidential Vault x Centrifuge RWA pool](https://nicoserranop.github.io/fhevm-foundry-template/)
- Video: [Confidential RWA Vault Demo (Centrifuge x Zama)](https://www.youtube.com/watch?v=lYSQakVytzw)
- Partner: [Centrifuge](https://centrifuge.io/)
- @zama-fhe/sdk version: 3.9.2
- @fhevm-solidity version: 0.11.1

## Background

### Zama

Zama is a coprocesor layer that provides FHE features to the EVM and enables confidential applications built on top of existing blockchain protocols. The cleaner way to integrate confidential computations to an existing protocol is to use an adapter contract as middleware between the user who wants confidentiality and the final blockchain protocol (e.g. DeFi vaults).

### Centrifuge

Centrifuge is a decentralized protocol for RWAs (Real-World Assets) that enables the tokenization and financing of off-chain assets on the blockchain. It provides a framework for creating and managing asset-backed tokens, deploy a single token in different networks and facilitates the on-chain and off-chain interactions required by RWA projects. RWA projects in Centrifuge provide a DeFi vault mechanism so users can deposit and redeem their assets.

## Problem

Retail users and institutions are coming on-chain to take advantage of DeFi opportunities, RWAs are part of the wave. However, RWA on-chain infrastructure is still public and leaks users' financial strategies and positions. This can result in front-running, loss of competitive advantage, political affiliation conflicts and potential financial losses.

RWA protocols often require asynchronous deposit and redeem operations due to off-chain processes and manager verification. That is why the Ethereum ecosystem has adopted the ERC-7540 Asynchronous Tokenized Vault Standard. The difference with the traditional ERC-4626 Tokenized Vault Standard is that the deposit and withdraw processes are split into two functions:

| Process | ERC-4626 (time T) | ERC-7540 (time T + Δ) |
|---------|---------|---------|
| Deposit | `deposit` | `requestDeposit` + `deposit` |
| Redeem  | `redeem`  | `requestRedeem` + `redeem` |

## Solution

Zama provides a way to confidentially interact with RWA protocols and protect sensitive financial information from on-chain observers. The proposal does not involve changing the Centrifuge protocol at all, only allowing the contract adapter to act as a single depositor/investor to the vault while it confidentially collects and manages individual users' positions.

### Technical proposal

The follow section describes the technical proposal deployed in Sepolia network. The existing Centrifuge protocol deployed on Sepolia requires administrative privileges to create new pools and set up pool managers. To overcome this challenge, an exact Centrifuge protocol replica was deployed using a EOA address as admin and manager.

1. **Centrifuge protocol:** hosts the DeFi vaults and allows whitelisted addresses to create new pools (vault and share tokens). The codebase was not modified at all, only a new instance was deployed in order to bypass the admin and manager restrictions.

2. **Adapter contract:** acts as the single depositor to the RWA vault on behalf of individual users. The adapter handles the request and execution of deposits and redeems in accordance with the asynchronous ERC-7540 standard. It is called  the **Vault Batcher** contract.

2.1. **Zama confidential token standard (ERC7984):** is used in two parts of the process. The first one is a confidential wrapper (cUSDC) to existing USDC. We reused the Sepolia USDC and cUSDC from Zama's documentation to simulate production scenarios of wrapping and unwrapping USDC into cUSDC. The second one is a confidential wrapper (cShares) of the ERC-20 shares token that manages the users' position and exchange rate in a confidential way. To Centrifuge, the Vault Batcher is the only investor but all the users' balances are managed using the cShares token contract.

3. **User interface:** allows users to interact with the Zama x Centrifuge confidential vault. The inteface handles balance encryptions and decryptions, deposits and redeems to the Vault Batcher and shows wait time for asynchronous operations.


### Instructions to interact
*with the confidential RWA vault (Zama x Centrifuge)*

1. Go to the user interface

2. Connect your wallet and generate a public key for FHE operations

3. Deposit ERC20 tokens (USDC) into the vault
3.1. The inteface encrypts the transaction amount, wraps USDC to cUSDC and sends cUSDC to the Vault Batcher.
3.2. The Vault Batcher sends a deposit request to the Centrifuge RWA vault. To the vault it looks like the batcher contract is the investor.
3.3. The Centrifuge RWA vault manager confirms the deposit request after any off-chain checks are completed (asynchronous operation).
3.4. The Centrifuge RWA vault shows a single position for the Vault Batcher using share tokens. The Vault Batcher manages each individual users' encrypted balances and yield accruals internally using FHE with cShare.

4. Redeem ERC20 tokens (USDC) from the vault
4.1. The interface sends a redeem request to the Vault Batcher, specifying the amount to redeem.
4.2. The Vault Batcher calculates the corresponding encrypted balance and yield accruals for the user using FHE.
4.3. The Vault Batcher sends a redeem request to the Centrifuge RWA vault. To the vault it looks like the single batcher contract is redeeming the funds.
4.4. The Centrifuge RWA vault manager confirms the redeem request after any off-chain checks are completed (asynchronous operation).
4.5. The Vault Batcher decrypts the redeemed amount and updates the user's encrypted balance accordingly.
4.6. The Vault Batcher transfers the redeemed ERC20 tokens (USDC) back to the user's wallet.


### Instructions to deploy

*Existing Centrifuge protocol*
1. Deploy the [Centrifuge protocol on Sepolia](https://github.com/NicoSerranoP/protocol) or use the existing deployment addresses.

2. Create a new pool in Centrifuge (vault and share tokens). Keep in mind the authorization parameters, we recommend using a FrezeeOnly hook that restrict pool interaction only to frozen addresses.

*New Zama deployments*
3. Deploy the Vault Batcher contracts (deposit and redeem) that will interact with the created pool.
```bash
script/sepolia/forge.sh script/sepolia/ConfidentialVault.s.sol:ConfidentialVault --sig 'deploy(address)' <owner>
```

4. Setup the contract addresses in the `website` directory to allow users interact with the confidential vault.

### Deployment addresses
The addresses below belong to the existing Centrifuge fork deployment `nico2` on Sepolia (chain ID `11155111`).

#### 1. Addresses used to create a new pool

| Contract or role | Address | Purpose in pool creation |
|---|---|---|
| Protocol admin / namespace / pool manager | `0xc84Fb6112cC572c5310C86ffDfDb762F2083B51d` | Signs the deployment and manages the pool |
| Hub | `0x1Ff158F4607839d3FCf38dFDf4A886c9eBa41580` | Creates and configures the pool, share class, accounts, prices and vault |
| Spoke | `0x1e6A2187C16775603290Ef528d48AbcA00eDDcd1` | Registers the USDC asset on the spoke side |
| Spoke registry | `0x04e126e5008db94941B0C36CE78b8f6a99a1dDAF` | Records and retrieves the deployed vault and share-token links |
| Hub registry | `0x309CFa8979f3790E9822382997D19996684f527B` | Resolves the pool ID for the selected pool index |
| Share class manager | `0xDC5d750EbE1B0080572161833671207097591A90` | Creates and previews the pool's share class |
| Share token registrar | `0x0FC92C83a5a3cE0c6f019702Ce708769414e78c0` | Deploys/configures the share token, hook and vault link |
| Ops guardian | `0x83Da9BC3073f95B5305eA6c3888CF0cffDC29f43` | Authorizes pool creation |
| Subsidy manager | `0x6F4cb2fca307c345C4C7a58085e48F71f37e6f15` | Funds pool cross-chain callback execution |
| Freeze-only hook | `0x4F1a01A48be983eA62edE4d2Ff270Bb6404e3506` | Applies the pool's transfer restriction: anyone not frozen can hold shares |
| Identity valuation | `0xf4AeC33A82fA48c060D7f84acf55a0B8F4aB0323` | Provides 1:1 asset valuation for the pool holding |
| Async request manager | `0xB09fda56dF19E94F3C4Af391430A028a4C6BB413` | Processes asynchronous deposit and redeem requests |
| Batch request manager | `0x2d19315Cff971029e69E4cD890Ff0Fa455b6688B` | Processes pool deposit/redeem request batches |
| Async vault factory | `0x17cC1Ac35a80BF6D7E06c416bCAFC88DAF0cF63C` | Deploys and links the ERC-7540 async vault |

#### 2. Existing Centrifuge pool addresses

| Contract | Address |
|---|---|
| Pool ID | `3139853365207367683` |
| Share class ID | `0x2b93000000000003000000000000000100000000000000000000000000000000` |
| Asset ID | `57920071456956002196257686552450170882` |
| Async ERC-7540 vault | `0xcF21E246ca07E490162986aaB5d7F6bD59A61c81` |
| Share token | `0x772B11568683f1Fa1F6F9D0508A3bffaaa0ce27e` |

#### 3. USDC and cUSDC addresses

| Token | Address | Description |
|---|---|---|
| USDC_MOCK | `0x9b5Cd13b8eFbB58Dc25A05CF411D8056058aDFfF` | Centrifuge pool asset; Sepolia mock USDC, 6 decimals |
| CONFIDENTIAL_USDC_MOCK / cUSDC | `0x7c5BF43B851c1dff1a4feE8dB225b87f2C223639` | Zama ERC-7984 confidential wrapper of USDC |

#### 4. Confidential vault batcher and cShare addresses

| Contract | Address |
|---|---|
| `DepositVaultBatcher.sol` | `0xd72EA7dEFDfC48D4158385D28BfA966f5334e7dd` |
| `RedeemVaultBatcher.sol` | `0x75D23291Bc5b61e1fa534858265EebE8CAEf8E98` |
| Confidential share wrapper (cShare) | `0x2ae38d3086556C7768A454532DBa7Bb23E94B1aA` |

## Future Work

1. The adapter contract looks like a single depositor to the RWA vault, this could carry some compliance risks. In order to mitigate these risks, Zama provides a decryption mechanism that allows authorized parties to audit individual users' positions without revealing them publicly on-chain. The mechanism to request decryption, verify authorization and perform the checks is future work until the integration is confirmed.

2. The frontend currently shows a specific Centrifuge DeFi vault users can interact with, but in order to offer the confidentiality feature to more users, the confidential vault options should be shown in the [official Centrifuge's app](https://app.centrifuge.io/).

3. We should talk about dust amounts in case Centrifuge is interested to handle this specific edge case.

4. To improve users' privacy we can integrate Zama's multi-vault router, which splits one confidential deposit across several vault batchers with an encrypted amount for each, so that the vault a user targets hides among the others in its group, which each get an encrypted zero. The batchers already support it: they take Zama's own cUSDC, as Zama's USDC vault batchers do, and implement the `join` the router calls (`test/VaultRouter.t.sol` runs it against the router's verified source). What remains is listing the batchers as a vault group in Zama's frontend app, alongside other async vaults.


## Development

If you are developing (human or agent) over this repository, please read the [TECHNICAL_README.md](/TECHNICAL_README.md) file to understand architecture, build and deployment commands.
