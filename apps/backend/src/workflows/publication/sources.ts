import type { MedusaContainer } from "@medusajs/framework/types";
import { ContainerRegistrationKeys } from "@medusajs/framework/utils";
import CartApprovalLink from "../../links/cart-approvals";
import { APPROVAL_MODULE } from "../../modules/approval";
import {
  approvalRequestedEventId,
  orderPlacedEventId,
  PublicationKind,
  PublicationModuleKind,
  PublicationStageInput,
} from "../../modules/publication";
import {
  ApprovalStatusType,
  ApprovalType,
  IApprovalModuleService,
} from "../../types";
import {
  ORDER_NOTIFICATION_FIELDS,
  orderPlacedStageInputs,
  resolveApprovalRequested,
} from "./notification-recipients";
import type { CommitMarker } from "./reconciliation-pass";

export type { CommitMarker };

/**
 * Reconciliation sources (CMPE 48A task E2).
 *
 * A source stages the intents of one kind from committed records. Its commit
 * marker is the link row that the business workflow writes last: the cart
 * link of an approval, or the cart link of a placed order. A marker exists
 * only after that write commits, so a reader never sees a transition before
 * its last commit. The workflow can still compensate while it holds the cart
 * lock, so a source reads the authoritative records only while it holds the
 * same lock.
 *
 * Each source stages notifications (N1): `qualify` resolves the recipients
 * of one eligible subject and returns one envelope for each recipient, or one
 * `unrouted` record.
 */

export type ReconciliationSource = {
  name: PublicationModuleKind;
  /** The business event ID of one subject's notification effect. */
  businessEventId(subjectId: string): string;
  /** Markers created at or after `from` (all markers when null), oldest first. */
  listMarkers(
    container: MedusaContainer,
    from: Date | null,
    take: number
  ): Promise<CommitMarker[]>;
  /** The marker of one subject, or null when the subject has none. */
  findMarker(
    container: MedusaContainer,
    subjectId: string
  ): Promise<CommitMarker | null>;
  /**
   * Read the committed records of the marker and build the stage inputs of
   * its notification effect, or return null when the transition is not
   * eligible. The caller holds the cart lock.
   */
  qualify(
    container: MedusaContainer,
    marker: CommitMarker
  ): Promise<PublicationStageInput[] | null>;
};

type LinkRow = Record<string, unknown> & { id: string; created_at: unknown };

const readLinks = async (
  container: MedusaContainer,
  entity: string,
  subjectField: string,
  filters: Record<string, unknown>,
  take?: number
): Promise<CommitMarker[]> => {
  const query = container.resolve(ContainerRegistrationKeys.QUERY);
  const { data } = await query.graph({
    entity,
    fields: ["id", "cart_id", subjectField, "created_at"],
    filters,
    pagination: {
      order: { created_at: "ASC", id: "ASC" },
      ...(take ? { take } : {}),
    },
  } as any);
  return (data as LinkRow[]).map((row) => ({
    id: row.id,
    created_at: new Date(row.created_at as string),
    subject_id: row[subjectField] as string,
    cart_id: row.cart_id as string,
  }));
};

const since = (from: Date | null) =>
  from ? { created_at: { $gte: from } } : {};

/** The cart link marks the end of the approval workflow's business writes. */
export const approvalRequestedSource: ReconciliationSource = {
  name: PublicationKind.APPROVAL_REQUESTED,
  businessEventId: approvalRequestedEventId,
  listMarkers: (container, from, take) =>
    readLinks(
      container,
      CartApprovalLink.entryPoint,
      "approval_id",
      since(from),
      take
    ),
  findMarker: async (container, approvalId) =>
    (
      await readLinks(container, CartApprovalLink.entryPoint, "approval_id", {
        approval_id: approvalId,
      })
    )[0] ?? null,
  qualify: async (container, marker) => {
    const [link] = await readLinks(
      container,
      CartApprovalLink.entryPoint,
      "approval_id",
      { id: marker.id }
    );
    const approvalService =
      container.resolve<IApprovalModuleService>(APPROVAL_MODULE);
    const [approval] = await approvalService.listApprovals({
      id: marker.subject_id,
    });
    if (
      !link ||
      !approval ||
      approval.cart_id !== marker.cart_id ||
      approval.type !== ApprovalType.ADMIN ||
      approval.status !== ApprovalStatusType.PENDING
    ) {
      return null;
    }
    return resolveApprovalRequested(container, {
      id: approval.id,
      cart_id: approval.cart_id,
      created_at: (approval as typeof approval & { created_at: Date })
        .created_at,
    });
  },
};

/**
 * Cart completion writes the order and its cart link. A quote's draft order
 * has no cart link, also after acceptance, so it never has a marker.
 */
export const orderPlacedSource: ReconciliationSource = {
  name: PublicationKind.ORDER_PLACED,
  businessEventId: orderPlacedEventId,
  listMarkers: (container, from, take) =>
    readLinks(container, "order_cart", "order_id", since(from), take),
  findMarker: async (container, orderId) =>
    (
      await readLinks(container, "order_cart", "order_id", {
        order_id: orderId,
      })
    )[0] ?? null,
  qualify: async (container, marker) => {
    const [link] = await readLinks(container, "order_cart", "order_id", {
      id: marker.id,
    });
    const query = container.resolve(ContainerRegistrationKeys.QUERY);
    const {
      data: [order],
    } = await query.graph({
      entity: "order",
      fields: ORDER_NOTIFICATION_FIELDS,
      filters: { id: marker.subject_id },
    });
    if (
      !link ||
      link.cart_id !== marker.cart_id ||
      !order ||
      order.is_draft_order ||
      order.status === "canceled"
    ) {
      return null;
    }
    return orderPlacedStageInputs({
      ...(order as unknown as Parameters<typeof orderPlacedStageInputs>[0]),
      cart_id: marker.cart_id,
    });
  },
};

export const RECONCILIATION_SOURCES: Record<
  PublicationModuleKind,
  ReconciliationSource
> = {
  [PublicationKind.APPROVAL_REQUESTED]: approvalRequestedSource,
  [PublicationKind.ORDER_PLACED]: orderPlacedSource,
};
