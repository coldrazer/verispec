// Adapter written by the coding agent from the generated template.
import { Order as Buggy } from './order.mjs';
import { Order as Fixed } from './order.fixed.mjs';
const Order = process.env.VERISPEC_IMPL === 'fixed' ? Fixed : Buggy;
const METHOD = {
  submit: 'submit', 'capture payment': 'capturePayment', 'print a label': 'printLabel', ship: 'ship',
  refund: 'refund', 'chargeback is received': 'chargeback', 'resolve a dispute': 'resolveDispute', archive: 'archive',
};
export async function createAdapter() {
  const o = new Order();
  return {
    async apply(verb, role) {
      const m = METHOD[verb];
      if (!m) return false;
      try { o[m]({ role }); return true; } catch { return false; }
    },
    async snapshot() { return { state: o.state, vars: { labelPrinted: o.labelPrinted, paymentCaptured: o.paymentCaptured } }; },
  };
}
