"use client";

/**
 * The monthly cash-deployment log on the Hedging page (Dec 2026; moved from
 * the AI brief's Cash cell). The SAME component and store as before
 * (`DeploymentLog`, pm:deployments via /api/kv/deployments: one entry added
 * or voided at a time, nothing deleted).
 */

import React from "react";
import { DeploymentLog } from "@/app/components/DeploymentLog";
import { Card } from "@/app/components/redesign/ui";

export default function CashLogPanel() {
  return (
    <Card title="Monthly cash deployment" sub="the day the client-cash installment actually went in">
      <div className="-mt-3 [&>div]:mt-0 [&>div]:border-t-0 [&>div]:pt-0 [&>div]:text-[13.5px]">
        <DeploymentLog />
      </div>
    </Card>
  );
}
