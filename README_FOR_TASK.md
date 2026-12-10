# Zama - Centrifuge Integration

## Overview

- Link to app: [Zama Centrifuge Integration](https://app.centrifuge.io/)
- Video: #TODO: put the video directly in the .md file
- Partner: [Centrifuge](https://centrifuge.io/)
- Zama SDK version: #TODO: specify the version used

## Background

### Zama

Zama is a coprocesor layer that provides FHE features to the EVM and enables confidential applications built on top of existing blockchain protocols. The cleaner way to integrate confidential computations to an existing protocol is to use an adapter contract as middleware between the user who wants confidentiality and the final blockchain protocol (e.g. DeFi vaults).

### Centrifuge

Centrifuge is a decentralized protocol for RWAs (Real-World Assets) that enables the tokenization and financing of off-chain assets on the blockchain. It provides a framework for creating and managing asset-backed tokens, deploy a single token in different networks and facilitates the on-chain and off-chain interactions required by RWA projects. RWA projects in Centrifuge provide a DeFi vault mechanism so users can deposit and redeem their assets.

## Problem

Retail users and institutions are coming on-chain to take advantage of DeFi opportunities, RWAs are part of the wave. However, RWA on-chain infrastructure is still public and leaks users' financial strategies and positions. This can result in front-running, loss of competitive advantage, political affiliation conflicts and potential financial losses.

It is worth pointing out that RWA protocols often require asynchronous deposit and redeem operations due to off-chain processes and manager verification. That is why the Ethereum ecosystem has adopted the ERC-7540 Asynchronous Tokenized Vault Standard. The difference with the traditional ERC-4626 Tokenized Vault Standard is that the deposit and withdraw processes are split into two functions:

| Process | ERC-4626 (time T) | ERC-7540 (time T + Δ) |
|---------|---------|---------|
| Deposit | `deposit` | `requestDeposit` + `deposit` |
| Redeem  | `redeem`  | `requestRedeem` + `redeem` |

## Solution

Zama provides a way to confidentially interact with RWA protocols and protect sensitive financial information from on-chain observers. The proposal does not involve changing the Centrifuge protocol at all, only allowing the contract adapter to act as a single depositor to the vault while it confidentially collects and manages individual users' positions.

### Technical proposal

The follow section describes the technical proposal deployed in Sepolia network. The existing Centrifuge protocol deployed on Sepolia requires administrative privileges to create new pools and set up pool managers. To overcome this challenge, an exact Centrifuge protocol replica was deployed using a EOA address as admin and manager.

1. **Centrifuge protocol:** hosts the DeFi vaults and allows whitelisted address to create new pools (vault and share tokens). The codebase was not modified at all, only a new instance was deployed in order to bypass the admin and manager restrictions.

2. **Adapter contract:** acts as the single depositor to the RWA vault on behalf of individual users. The adapter handles the request and execution of deposits and redeems in accordance with the asynchronous ERC-7540 standard.

2.1. **Zama confidential standard:** is part of the Adapter contract and in charge of receiving ERC20 tokens (USDC), encrypting them for confidentiality (using FHE), tracking user balances and yield accruals, and depositing the aggregated ERC20 tokens (USDC) into the Centrifuge RWA vault.

3. **User interface:** allows users to interact with the Zama x Centrifuge confidential vault (Centrifuge RWA vault + Zama adapter). The inteface handles funds encryptions and decryptions, deposits and redeems to Zama adapter and shows wait time for asynchronous operations.


### Instructions to interact
*with the confidential RWA vault (Zama x Centrifuge)*

1. Go to the user interface

2. Connect your wallet and generate a public key for FHE operations

3. Deposit ERC20 tokens (USDC) into the Zama adapter
3.1. The inteface encrypts the transaction amount, sends USDC to the Zama adapter and register your encrypted balance with the adapter.
3.2. The Zama adapter sends a deposit request to the Centrifuge RWA vault. To the vault it looks like the adapter contract is the investor.
3.3. The Centrifuge RWA vault manager confirms the deposit request after any off-chain checks are completed (asynchronous operation).
3.4. The Centrifuge RWA vault shows a single position for the Zama adapter. The Zama adapter manages each individual users' encrypted balances and yield accruals internally using FHE.

4. Redeem ERC20 tokens (USDC) from the Zama adapter
4.1. The interface sends a redeem request to the Zama adapter, specifying the amount to redeem.
4.2. The Zama adapter calculates the corresponding encrypted balance and yield accruals for the user using FHE.
4.3. The Zama adapter sends a redeem request to the Centrifuge RWA vault. To the vault it looks like the adapter contract is redeeming the funds.
4.4. The Centrifuge RWA vault manager confirms the redeem request after any off-chain checks are completed (asynchronous operation).
4.5. The Zama adapter decrypts the redeemed amount and updates the user's encrypted balance accordingly.
4.6. The Zama adapter transfers the redeemed ERC20 tokens (USDC) back to the user's wallet.


### Instructions to deploy
TODO:

### Deployment addresses
TODO:

## Future Work

1. The adapter contract looks like a single depositor to the RWA vault, this could carry some compliance risks. In order to mitigate these risks, Zama provides a decryption mechanism that allows authorized parties to audit individual users' positions without revealing them publicly on-chain. The mechanism to request decryption, verify authorization and perform the checks is future work until the integration is confirmed.

2. The frontend currently shows a specific Centrifuge DeFi vault users can interact with, but in order to offer the confidentiality feature to more users, the confidential vault options should be shown in the [official Centrifuge's app](https://app.centrifuge.io/).

3. We should talk about dust amounts in case Centrifuge is interested to handle this specific edge case.

4. To improve users' privacy we can integrate a Multi-vault router that aggregates deposits from multiple users and distributes them across different Centrifuge RWA vaults without exposing individual users' preferences.
