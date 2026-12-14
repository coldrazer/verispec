// Example implementation a coding agent might write for the "Order lifecycle" ticket.
// Fixed version: shipping requires a Paid order.

export class Order {
  constructor() { this.state = 'Draft'; this.labelPrinted = false; this.paymentCaptured = false; }
  #need(cond, msg) { if (!cond) throw new Error(msg); }
  submit({ role }) { this.#need(role === 'Customer' && this.state === 'Draft', 'cannot submit'); this.state = 'Submitted'; }
  capturePayment({ role }) { this.#need(role === 'System' && this.state === 'Submitted', 'cannot capture'); this.state = 'Paid'; this.paymentCaptured = true; }
  printLabel({ role }) { this.#need(role === 'Warehouse' && ['Submitted', 'Paid'].includes(this.state), 'cannot print'); this.labelPrinted = true; }
  ship({ role }) {
    this.#need(role === 'Warehouse' && this.labelPrinted, 'label first');
    this.#need(this.state === 'Paid', 'cannot ship'); 
    this.state = 'Shipped';
  }
  refund({ role }) { this.#need(role === 'Billing Admin' && ['Submitted', 'Paid'].includes(this.state), 'cannot refund'); this.state = 'Refunded'; }
  chargeback({ role }) { this.#need(role === 'System' && this.state === 'Paid', 'no chargeback'); this.state = 'Disputed'; }
  resolveDispute({ role }) { this.#need(role === 'Billing Admin' && this.state === 'Disputed', 'no dispute'); this.state = 'Refunded'; }
  archive({ role }) { this.#need(role === 'System' && this.state === 'Draft', 'cannot archive'); this.state = 'Archived'; }
}
