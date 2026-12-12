import { useState } from "react";
import { formatUnits, parseUnits } from "viem";

import { SHARE_DECIMALS, sideConfig, TOKEN_DECIMALS, type ConfidentialVault } from "../config/deployment";
import { useAction } from "../hooks/useAction";
import { useBatchActions } from "../hooks/useBatchActions";
import { useManagerActions, usePoolQueues } from "../hooks/useManager";
import { formatAmount, parseAmount } from "../lib/format";
import { ActionButton, ActionError, AmountInput } from "./ui";

/**
 * The pool manager's steps, which on a real Centrifuge pool happen off this app after off-chain checks. Shown
 * only to the replica pool's manager, so a demo can run a whole batch cycle from one place.
 */
export function ManagerConsole({ vault }: { vault: ConfidentialVault }) {
  const queues = usePoolQueues(true);
  const manager = useManagerActions();
  const depositNotify = useBatchActions(sideConfig(vault, "deposit"));
  const redeemNotify = useBatchActions(sideConfig(vault, "redeem"));

  const [assets, setAssets] = useState("");
  const [shares, setShares] = useState("");
  const [price, setPrice] = useState("");

  const approveDeposit = useAction();
  const issue = useAction();
  const notifyDeposit = useAction();
  const approveRedeem = useAction();
  const revoke = useAction();
  const notifyRedeem = useAction();
  const priceAction = useAction();

  const assetAmount = parseAmount(assets, TOKEN_DECIMALS);
  const shareAmount = parseAmount(shares, SHARE_DECIMALS);
  const priceValue = /^\d+(\.\d{0,18})?$/.test(price.trim()) && Number(price) > 0 ? parseUnits(price.trim(), 18) : undefined;

  return (
    <section className="card manager" aria-label="Pool manager console">
      <div className="card-head">
        <div>
          <h3 className="card-title">Pool manager console</h3>
          <p>
            You manage this Centrifuge pool. These are the asynchronous ERC-7540 steps a manager takes after
            off-chain checks; investors never see this panel.
          </p>
        </div>
        <span className="tag tag-warn">Manager only</span>
      </div>

      <div className="manager-grid">
        <div className="stack-sm">
          <strong className="small">Deposits</strong>
          <p className="hint">
            Pending approval: {queues.pendingDeposit !== undefined ? `${formatAmount(queues.pendingDeposit)} USDC` : "…"}
          </p>
          <AmountInput
            id="mgr-assets"
            label="Approve"
            unit="USDC"
            value={assets}
            onChange={setAssets}
            onMax={queues.pendingDeposit ? () => setAssets(formatUnits(queues.pendingDeposit!, TOKEN_DECIMALS)) : undefined}
          />
          <ActionButton
            small
            action={approveDeposit}
            disabled={!assetAmount}
            onRun={() => approveDeposit.run((ctx) => manager.approveDeposits(ctx, assetAmount!), { success: "Deposits approved" })}
          >
            1 · Approve deposits
          </ActionButton>
          <ActionError action={approveDeposit} />
          <ActionButton small variant="secondary" action={issue} onRun={() => issue.run((ctx) => manager.issueShares(ctx), { success: "Shares issued" })}>
            2 · Issue shares
          </ActionButton>
          <ActionError action={issue} />
          <ActionButton
            small
            variant="secondary"
            action={notifyDeposit}
            onRun={() => notifyDeposit.run((ctx) => depositNotify.notify(ctx), { success: "Deposit batcher notified" })}
          >
            3 · Deliver to the batcher
          </ActionButton>
          <ActionError action={notifyDeposit} />
        </div>

        <div className="stack-sm">
          <strong className="small">Withdrawals</strong>
          <p className="hint">
            Pending approval:{" "}
            {queues.pendingRedeem !== undefined ? `${formatAmount(queues.pendingRedeem, SHARE_DECIMALS)} TSHARE` : "…"}
          </p>
          <AmountInput
            id="mgr-shares"
            label="Approve"
            unit="TSHARE"
            value={shares}
            onChange={setShares}
            onMax={queues.pendingRedeem ? () => setShares(formatUnits(queues.pendingRedeem!, SHARE_DECIMALS)) : undefined}
          />
          <ActionButton
            small
            action={approveRedeem}
            disabled={!shareAmount}
            onRun={() => approveRedeem.run((ctx) => manager.approveRedeems(ctx, shareAmount!), { success: "Withdrawals approved" })}
          >
            1 · Approve withdrawals
          </ActionButton>
          <ActionError action={approveRedeem} />
          <ActionButton small variant="secondary" action={revoke} onRun={() => revoke.run((ctx) => manager.revokeShares(ctx), { success: "Shares revoked" })}>
            2 · Revoke shares
          </ActionButton>
          <ActionError action={revoke} />
          <ActionButton
            small
            variant="secondary"
            action={notifyRedeem}
            onRun={() => notifyRedeem.run((ctx) => redeemNotify.notify(ctx), { success: "Withdrawal batch notified" })}
          >
            3 · Deliver to the batcher
          </ActionButton>
          <ActionError action={notifyRedeem} />
        </div>

        <div className="stack-sm">
          <strong className="small">Share price (yield)</strong>
          <p className="hint">
            Current: {queues.sharePrice !== undefined ? `${Number(formatUnits(queues.sharePrice, 18)).toFixed(4)} USD` : "…"} per
            share. The next issuance or revocation uses it.
          </p>
          <div className="field">
            <label className="field-label" htmlFor="mgr-price">
              New price
            </label>
            <div className="input-wrap">
              <input
                id="mgr-price"
                className="input"
                inputMode="decimal"
                placeholder="1.10"
                value={price}
                onChange={(e) => setPrice(e.target.value.replace(/[^\d.]/g, ""))}
              />
              <span className="input-unit">USD</span>
            </div>
          </div>
          <ActionButton
            small
            action={priceAction}
            disabled={!priceValue}
            onRun={() => priceAction.run((ctx) => manager.updateSharePrice(ctx, priceValue!), { success: "Share price updated" })}
          >
            Update and publish price
          </ActionButton>
          <ActionError action={priceAction} />
        </div>
      </div>
    </section>
  );
}
