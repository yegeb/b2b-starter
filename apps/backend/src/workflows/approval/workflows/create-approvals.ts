import { Modules } from "@medusajs/framework/utils";
import { transform } from "@medusajs/framework/workflows-sdk";
import {
  acquireLockStep,
  createRemoteLinkStep,
  releaseLockStep,
} from "@medusajs/medusa/core-flows";
import { createWorkflow, WorkflowResponse } from "@medusajs/framework/workflows-sdk";
import { APPROVAL_MODULE } from "../../../modules/approval";
import { ModuleCreateApproval } from "../../../types";
import { stageApprovalNotificationsStep } from "../../publication/steps/stage-approval-notifications";
import { createApprovalStep } from "../steps";
import { createApprovalStatusStep } from "../steps/create-approval-status";

/**
 * The cart lock serializes approval requests with each other and with cart
 * completion, using the key and limits of the core complete-cart workflow. It
 * also tells the publication reconciliation pass that a request is still in
 * progress.
 */
const CART_LOCK_TIMEOUT_SECONDS = 30;
const CART_LOCK_TTL_SECONDS = 120;

export const createApprovalsWorkflow = createWorkflow(
  "create-approvals",
  function (input: ModuleCreateApproval | ModuleCreateApproval[]) {
    const cartIds = transform(input, (input) => {
      const approvals = Array.isArray(input) ? input : [input];
      return approvals.map((approval) => approval.cart_id);
    });

    acquireLockStep({
      key: cartIds,
      timeout: CART_LOCK_TIMEOUT_SECONDS,
      ttl: CART_LOCK_TTL_SECONDS,
    });

    const result = createApprovalStep(input);

    const approvalStatusResult = createApprovalStatusStep(cartIds);

    const approvalLinkData = transform(result, (approval) => {
      const approvals = Array.isArray(approval) ? approval : [approval];
      return approvals.map((approval) => ({
        [Modules.CART]: {
          cart_id: approval.cart_id,
        },
        [APPROVAL_MODULE]: {
          approval_id: approval.id,
        },
      }));
    });

    const approvalStatusLinkData = transform(approvalStatusResult, (status) => {
      const statuses = Array.isArray(status) ? status : [status];
      return statuses.map((status) => ({
        [Modules.CART]: {
          cart_id: status.cart_id,
        },
        [APPROVAL_MODULE]: {
          approval_status_id: status.id,
        },
      }));
    });

    const linkData = transform(
      [approvalLinkData, approvalStatusLinkData],
      (data) => {
        return data.flat();
      }
    );

    createRemoteLinkStep(linkData);

    // The cart links are the last business write, so each staged intent
    // belongs to a committed, linked approval. The cart lock is still held,
    // so the recipients come from the records that the request committed.
    stageApprovalNotificationsStep(result);

    releaseLockStep({ key: cartIds });

    return new WorkflowResponse(result);
  }
);
