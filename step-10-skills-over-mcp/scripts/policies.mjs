// The sample sales policies for two companies, as numbered rules. The embed
// script (scripts/embed.mjs) splits each document into ONE PASSAGE PER RULE and
// loads it for a company, so every answer can cite the document and the rule.
//
// Two profiles so you can prove per-company answers in instruction 8: give one of
// your test companies profile "a" and the other "b". They deliberately DIFFER —
// most visibly, profile "a" allows up to 25% discount and profile "b" only 15% —
// so the SAME question ("can I give a standing customer 20% off?") must get a
// different, correctly-cited answer for each company.
//
// Each rule is written to be understandable on its own (book 19.13): it names what
// it is about, so a single passage is a complete, citable unit.

export const POLICY_SETS = {
	a: {
		label: "Generous distributor (discounts up to 25%)",
		documents: {
			discounts: {
				title: "Discount policy",
				rules: [
					"A new customer may be given up to 10% off their first order.",
					"A standing customer may be given up to 25% off an order over 100,000 rupees.",
					"Any discount above 25% needs the regional manager's written approval before the order is placed.",
					"A central seasonal promotion overrides these discount limits for the dates it names.",
				],
			},
			returns: {
				title: "Returns policy",
				rules: [
					"Unopened goods may be returned within 30 days for a full refund.",
					"Opened goods may be returned within 14 days only if they are faulty, for a replacement or a refund.",
					"Chilled and perishable goods cannot be returned once they have been delivered.",
					"Every return must quote the original invoice number.",
				],
			},
			credit: {
				title: "Credit terms",
				rules: [
					"An approved customer has 30 days from the invoice date to pay.",
					"A new account is given a credit limit of 200,000 rupees until it has a payment history.",
					"An account more than 15 days overdue is placed on hold until it is paid.",
					"Payment within 7 days of the invoice earns a 2% early-settlement discount.",
				],
			},
		},
	},
	b: {
		label: "Strict retailer (discounts up to 15%)",
		documents: {
			discounts: {
				title: "Discount policy",
				rules: [
					"A new customer may be given up to 5% off their first order.",
					"A standing customer may be given up to 15% off an order over 150,000 rupees.",
					"Any discount above 15% needs head-office approval before the order is placed.",
					"A clearance line is sold at its marked price and is not open to any further discount.",
				],
			},
			returns: {
				title: "Returns policy",
				rules: [
					"Unopened goods may be returned within 14 days for a full refund.",
					"Opened goods are accepted back within 7 days only if they are faulty, for a replacement.",
					"Frozen and cold-chain goods cannot be returned once they have left the depot.",
					"Every return must quote the original receipt and the customer's account number.",
				],
			},
			credit: {
				title: "Credit terms",
				rules: [
					"An approved customer has 14 days from the invoice date to pay.",
					"A new account is given a credit limit of 100,000 rupees until it has a payment history.",
					"An account more than 7 days overdue is suspended until it is cleared.",
					"No early-settlement discount is offered for paying ahead of the due date.",
				],
			},
		},
	},
};

export const POLICY_PROFILES = Object.keys(POLICY_SETS);
