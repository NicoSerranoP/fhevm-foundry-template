# Reflection

## Product feedback
*One thing in the SDK or docs that cost you time: what happened, and what you would change.*

1. I initially tried to use Scaffold ETH 2.0 to build the project and later on realize that there was this fhevm-foundry-template available to use. It would be interesting to add a frontend template so we have a complete smart contracts and frontend setup for testing purposes.

2. We need a template repository for Confidential Vaults. I used [fhevm-foundry-template](https://github.com/NicoSerranoP/fhevm-foundry-template) and worked fine until integrating the Zama SDK that required a couple of read functions that I didn't implement. For faster integrations, it would be nice to have an example so it is clear what functions the SDK expects to be present in the smart contract.

3. The Confidential Vault section should take more about async vaults (ERC-7540) and how to integrate with them.

4. The AI skills should be more visible in the documentation so new comers can install them and start discussing ideas with their agents.

5.  `@fhevm/solidity 0.13.4` can't be adopted yet, because Zama's local test framework (forge-fhevm) doesn't support it

## AI assistance
*If you used AI tools, how you used them, and one thing they got wrong.*

I used multiple AI agents (Claude Code, Codex and Github Copilot) in my daily development workflow to assist with code generation, debugging and planning. In this task I divided the responsibilities as follows:

- **Understanding Centrifuge protocol:** used Codex to understand the architecture, authorization mechanisms and entry points for the protocol. I also used to clarify ERC-7540 asynchronous operations and why they are important in real-world scenarios.

- **Deploying Centrifuge protocol:** used Claude Code to modify the deployment scripts to instantiate a new replica of the Centrifuge protocol that would work with my test EOA address instead of Centrifuge's Safe address.

- **Building the Zama confidential vault:** used Claude Code and Codex to implement the vault using Zama skills. Developed critical features by hand, viewer functions handled over to the agents. After it, I ran a pashov auditor AI skill to verify the edge cases. Finally, a human review to understand how the contract works and ensure I can maintain it properly over time.

- **Building the frontend interface:** used Claude Code and AI skills to built a frontend from the ground up to present the demo. Due to demo purposes, I decided to delegate the frontend build process entirely to the agents and I reviewed the final work to make more intuitive. In a production scenario, we will be using external wallet integrations and secret management that should be throughfully audited end to end.


## Alternative integrations

I have been a privacy advocate for a while and Zama is one of flagship companies bringing privacy-preserving technologies to mainstream applications. My initial thought after reading the task was to integrate Zama as closely as possible to users so they can take advantage of the confidentiality features. In my opinion the first application any crypto user interacts with is their wallet, and Metamask is one of the most widely used wallets in the ecosystem. I started some discussions with ChatGPT to explore feasibility but concluded that the hosted version with demo mode required for the task was not possible at the moment. I needed an Expo Simulator subscription that would allow me to share a preview URL of Metamask mobile app integrated with Zama to encrypt USDC as cUSDC and use it in available DeFi protocols.

I just wanted to highlight that I believe tackling the wallet corner of the ecosystem could help us bring privacy-preserving applications to more people.
