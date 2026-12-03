# Product Purchase and Technician Install Workflow

## Purpose

Let a customer buy a product by itself or ask the shop technician to install it. A product sale and a technician service are separate order items: buying engine oil does not automatically mean the shop performed an oil change.

## Cashier workflow

1. Select the customer and, when relevant, their vehicle before adding products.
2. Add a product to the POS order.
3. Resolve the technician service for that product:
   - A product-level **Technician install service** link takes precedence.
   - If the product has no link, use its product category's link.
   - If neither has a link, add the product only and show no prompt.
4. If a matching technician service is configured and the customer is a saved customer with a vehicle, ask:

   **Do you want the technician to install it?**

   - **Yes, add service**: add the linked technician service to the same order.
   - **No, product only**: keep the product on the order and add no service.
5. Do not ask again if that matching service is already on the current order. Additional product quantity must not create duplicate service lines.
6. The question appears when the cashier adds the eligible product, not when they press **Process to Payment**. Payment proceeds normally after the cashier makes that choice.

### Walk-in customers

Walk-in Guest purchases remain normal product-only sales. Do not show the install question, add a service, or create a bay/technician job for a walk-in order. A customer who wants shop installation must first be selected or added as a saved customer with a vehicle.

### Saved customers

A saved customer may buy products without service. The prompt is optional: choosing **No, product only** must never create service work. Choosing **Yes, add service** adds the configured service and makes the order eligible for the appropriate technician workflow.

## Back-office configuration

- On **Product Categories**, allow an optional **Technician install service** link.
- On each product's add/edit form, allow the same optional link.
- Dropdowns contain active **repair/technician services only**. Exclude wash services such as Exterior Wash, Interior Cleaning, and Full Wash.
- A product-specific link overrides its category link. A blank product link inherits the category link. If both are blank, no prompt is shown.
- Keep an active **Oil Change** repair service available so engine oil can be linked to it.
- On categories that normally imply technician work (for example, **Engine Oils**), show an administrative warning when no service is linked. This is a setup warning; it must not invent a service link or prompt the cashier until configured.

## Examples

| POS situation | Cashier sees | Order and operations result |
|---|---|---|
| Walk-in buys engine oil | No question | Product only; deduct product stock once; no bay job |
| Saved customer with vehicle buys engine oil; Oil Change is linked | Install question | **Yes** adds Oil Change service; **No** remains product-only |
| Saved customer buys a product with no product or category link | No question | Product only; no service or bay job |
| Matching service is already on the order | No repeat question | Keep one service line; additional product quantity does not duplicate it |
| Customer buys a filter and chooses product only | Install question only if a technician service is configured | Product sale only; no technician job unless the cashier chooses to add the linked service |

## Billing and inventory rules

- Charge the product once and deduct its stock once when the product sale is committed.
- Adding an install service adds only the service charge; it does not sell or deduct the same product a second time.
- A service-only order does not deduct a product unless a technician records actual product consumption under the separate stock-consumption workflow.
- If technician usage differs from the quantity already sold, adjust only the difference. Do not deduct the sold quantity again.
- Keep product quantity, service quantity, prices, and stock movements traceable as separate order details.

## Bay and technician routing

- Only service lines create bay or technician jobs. Product lines never create jobs, regardless of their category name.
- Product-only orders create no bay task.
- A wash service routes to a wash bay; a repair service such as Oil Change routes to the technician bay.
- The prompt adds a service line only after the customer has agreed through the cashier. No work is queued from a product purchase alone.

## Acceptance checks

1. Walk-in can add an eligible product without seeing the prompt; no service or job is created.
2. Saved customer with a vehicle sees the prompt only when an eligible linked product is added.
3. **No, product only** leaves the order and queue free of the service.
4. **Yes, add service** adds exactly one linked repair service and routes it to the correct work area.
5. Product-level service mapping wins over the category mapping; category mapping is the fallback.
6. Missing mappings suppress the prompt; the category page identifies expected but unconfigured mappings.
7. Product stock is deducted once; service addition does not deduct that sold product again.
8. Re-adding product quantity does not repeatedly prompt or duplicate a service already on the order.

