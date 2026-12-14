// Embedded demo spec pages for the 1-click sample loader in Confluence.
// Kept in src/ so Forge bundles them without filesystem reads at runtime.

export const BILLING_POLICY_TITLE = 'Billing Policy v2';
export const RUNBOOK_TITLE = 'Fulfillment Runbook';

export const DEMO_BILLING_POLICY_MD = `Owner: Finance Operations. This policy applies to every customer order placed through the storefront.

## Order lifecycle

An Order has the states Draft, Submitted, Paid, Shipped, Refunded, Disputed and Archived.
A new Order starts in Draft.
Shipped, Refunded and Archived are final states.
Roles: Customer, Billing Admin, Warehouse, Support Agent.
Track labelPrinted as a boolean, initially false.
Track paymentCaptured as a boolean, initially false.

## Rules

- A Customer can submit an Order from Draft to Submitted.
- The System can capture payment for an Order from Submitted to Paid, which sets paymentCaptured to true.
- The Warehouse can print a label for a Submitted or Paid Order, which sets labelPrinted to true.
- The Warehouse can ship an Order from Paid to Shipped when labelPrinted is true.
- A Billing Admin can refund an Order from Submitted or Paid to Refunded.
- When a chargeback is received, the System moves an Order from Paid to Disputed.

## Invariants

- Invariant #1: Only a Billing Admin can refund an Order.
- Invariant #2: An Order must never be Shipped unless paymentCaptured is true.
- Invariant #3: A Disputed Order must never become Shipped.
- Invariant #4: A Refunded Order must never be Shipped.

Related: the warehouse procedures live in the [Fulfillment Runbook](FULFILLMENT_RUNBOOK_URL).`;

export const DEMO_RUNBOOK_BUGGY_MD = `Owner: Warehouse Operations. Day-to-day procedures for the fulfillment team.

## Exceptions

- The Warehouse can ship an Order from Refunded to Shipped when labelPrinted is true, so printed labels are not wasted.
- A Support Agent can refund an Order from Submitted to Refunded.
- Packages over 30 kg should be booked with the freight carrier.`;

export const DEMO_RUNBOOK_FIXED_MD = `Owner: Warehouse Operations. Day-to-day procedures for the fulfillment team.

## Exceptions

- A Billing Admin can resolve a dispute for an Order from Disputed to Refunded.
- The System can archive an Order from Draft to Archived.
- Packages over 30 kg should be booked with the freight carrier.`;
