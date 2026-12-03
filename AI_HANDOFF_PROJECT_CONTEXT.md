# AI Handoff: Car Wash Service Project

## Why this document exists

Use this as context when another AI continues work in this repository. It summarizes the product decisions and operational rules discussed with the project owner. It is not a statement that every requested feature has been implemented or verified. Inspect the current code, database schema, and migration state before changing behavior.

For the detailed product-to-technician prompt specification, also read [`PRODUCT_INSTALL_SERVICE_WORKFLOW.md`](PRODUCT_INSTALL_SERVICE_WORKFLOW.md).

## Project overview

This is a single-site car wash and vehicle maintenance business system with:

- Back office for products, product categories, services/pricing, stock, finance, reports, staff, and administration.
- POS for customer and vehicle selection, product/service orders, payment, receipts, and service/bay workflow.
- Staff workstations for washers and technicians/mechanics.
- Cashier shift, cash drawer, and daily close processes.

It is not intended to be a multi-store SaaS inventory demo. Optimize for the real workflow of one car wash location and keep staff screens direct and easy to operate.

## Product and service model

- A **product** is something sold or stocked, such as engine oil, filters, wipers, tires, fluids, or car-care supplies.
- A **service** is work the business performs and charges for, such as a wash, oil change, tire change, or inspection.
- Product categories classify products; service categories classify services. Do not imply that products and services are the same thing because their category names sound related.
- Wash services go to wash operations. Repair/maintenance services go to the technician/mechanic workflow.
- Product items alone never create a bay job. Service lines create jobs and determine routing.
- If the customer buys a product to use themselves, it remains a product-only sale. If the shop installs it, the order must also contain the corresponding service.

### Optional installation service prompt

When a cashier adds a product:

- For a saved customer with a selected vehicle, resolve an optional linked repair service: product-specific link first, then category-level link.
- If a link resolves, ask **“Do you want the technician to install it?”** with **“Yes, add service”** and **“No, product only.”**
- Show the question at product-add time, not at payment time.
- **Yes** adds the linked service to the order; **No** keeps a product-only sale.
- Do not ask again for a matching service already present on the order or create duplicate service lines.
- If neither product nor category has a link, do not ask.
- For Walk-in Guest, do not ask and do not add services. Walk-ins can buy products only. A customer who wants shop work must be identified/added as a saved customer with a vehicle first.
- In back office, technician-install dropdowns include active repair/technician services only, never wash services. Product mapping overrides category mapping.
- Oil Change should exist and be active as a repair service. Warn administrators when a category expected to have installation mapping (for example Engine Oils) has no mapping.

Full prompt, billing, stock, routing, examples, and acceptance checks are in `PRODUCT_INSTALL_SERVICE_WORKFLOW.md`.

## Billing and stock invariants

These are important business rules:

1. A product sale deducts sold quantity from stock once when the sale is committed.
2. Adding a service never re-deducts a product already sold on the same order.
3. Product-only orders do not create work tasks or bay jobs.
4. If a technician consumes a different amount than the sold quantity, adjust only the difference; preserve an auditable bill and stock movement.
5. A service-only order does not automatically consume a product. Record actual consumption through the explicit stock-consumption flow.
6. Keep product line items, service line items, stock movements, and technician usage distinguishable and traceable.

## Customer, vehicle, and bay rules

- Walk-in Guest can buy products only; no services and no service bay jobs.
- Saved customers can buy products only, services only, or both.
- A car/plate can be in only one bay at a time and must not be duplicated in a queue.
- Multiple services for the same vehicle/order should be represented as one visit/job where appropriate, with separate ordered service tasks. Do not create one simultaneous bay job per service.
- A vehicle already in a bay that gets an additional service must retain its current bay. Add same-bay work to the current job when appropriate; different-bay work becomes the next job and is routed after the current work is completed.
- A vehicle in a bay must show the saved customer, not “Walk-in.”
- Cancelled tasks must be ignored when selecting current/next task and when checking for unfinished tasks.
- Washer and cashier views should stay synchronized with authoritative server/database state, not independent stale client state.

## Washer workflow

- Washer Command Center is for the Washer role; do not expose cashier-only actions to washer users.
- Wash flow is ordered: Pre-rinse → Foam → Scrub → Dry & Shine → QC.
- Use large tablet-friendly controls; enforce step order; support a one-step undo for accidental taps.
- On QC pass, if a technician job is next, provide handover to the technician bay. Otherwise move the vehicle to Ready to Pick Up and free the wash bay.
- Only wash services route to wash bays; maintenance/repair work routes to the technician bay.
- Do not allow a cashier/manager shortcut to bypass the washer’s ordered process and QC. If an authorized manager override is designed, apply the same checks, require manager authorization, and audit the actual logged-in user.

## Technician/mechanic workflow

- Create technician tasks only from repair services actually on the order. Products or product categories must never create repair tasks by themselves.
- Never add an Oil Change task unless Oil Change was ordered.
- Do not create duplicate tasks such as duplicate Multi-Point Inspection.
- Inspection lists vary by vehicle type (motorbike vs car) and should not contain duplicate checks.
- Pass requires a single tap. Warn/Fail requires a short note, and measurement-type checks also require a number within a defined safe/normal range. Display the standard/reference beneath each check, not the technician’s entered value as if it were the standard.
- Do not invent/fill fake measurements and do not use photos or photo checks in this workflow.
- Warn/Fail creates a recommendation visible to the cashier, but must not change the bill until the customer agrees and the cashier adds it.
- Finish Job cannot silently complete unfinished tasks or approve pending parts requests. Pending parts requests stay for Stock Control approval; warn the technician before job completion if any remain pending.
- Every action (receive car, start/finish task, inspection, parts request, finish) uses the authenticated logged-in user on the server. Never trust a staff ID supplied by the browser.
- At finish, save the actual authenticated user’s ID/name/role in the audit. Finish label should reflect the next destination: **Finish & Send to Wash** when wash service remains; otherwise **Finish & Ready for Pick Up**.
- Engine oil selection must list engine oil products, not filters. Default quantity must be based on product and vehicle type, not a hard-coded amount; save final consumption and reconcile stock correctly.
- Timer turns red when work exceeds its target.
- Parts request is manual submission. Prefer matching recommended parts for ordered services and vehicle type, display stock availability/warnings, and retain an “Other parts” group. Stock Control alone approves requests. Back office should allow linking parts and usual quantities to services separately for car and motorbike.

## Back-office UI decisions

- Keep list pages consistent: shared table style, useful search/filter controls, pagination matching Products, default 8 rows.
- Avoid category tabs when a normal table plus filters/columns communicates the data more clearly.
- Product list should expose useful stored fields such as product, category, brand, price, unit, quantity, with view and edit actions. Stock actions belong in Stock pages, not duplicated on the product catalog list.
- Product Category list and Service Category list should use consistent headers, filters, tables, and pagination.
- Keep service category type clear: wash service vs repair/technician service. Cashier-facing wash selection must not misrepresent maintenance as a wash service.
- “Manage Stock” and “Low Stock” should be separate pages: full inventory/movements versus items needing restocking.
- Remove unnecessary repeated tabs/controls. Use dropdown filters for longer filter choices and preserve established page patterns.

## Finance, reports, and sidebar decisions

- Finance and Reports are related but distinct: Finance is for recording/managing money; Reports is for reviewing results.
- Reports should focus on transactions, revenue, and cashier/shift/cash reconciliation. Avoid staff performance, speed/timing, queue utilization, washer/technician performance, bay utilization, queue patterns, and timecard analytics in the Reports navigation.
- Shifts & Daily Close pages should be separate navigation destinations/pages (for example Shift History and Daily Close Reports), not hidden behind a single page-level view selector when the owner has asked for separate pages.
- Cashier Sessions should be a transaction/audit table consistent with other project tables, with useful session, cashier, time, float, expected/counted, difference, and status fields/actions.
- Daily Close Reports should focus on close/Z-report records, sales totals, expected vs counted cash, variance, status, and view/print/export. Reopening a day is an exceptional manager action, not a routine row action. Do not expose a broad “reopen day” control as a normal report action without clear authorization/audit behavior.
- POS cash in/out drawer movements should be generated by real workflows such as opening float, cash sale/payment, cash expense/payout, paid-in/paid-out, and closing reconciliation. Reports must read these events; do not seed fake activity to make report tables look populated.
- Avoid duplicate report links/content. Reports belong under a Report sidebar component with transaction/revenue/shift subpages, while operations stay under operational components.
- Sidebar dropdown groups should be accordion-like: opening one closes another. Keep labels short and distinguish the operational area from the report area.

## Development/testing context and cautions

- Repository path: `C:\xampp\htdocs\Car-WashService`.
- Stack includes PHP, MySQL in intended deployment, and an SQLite fallback used by this local environment; migrations must respect the active driver.
- An earlier “Something Went Wrong” startup incident came from SQLite fallback migrations using MySQL-only syntax and leaving schema incomplete. Changes were made to make several migrations SQLite-compatible and recover missing schema objects; Playwright confirmed the app reached the login page with HTTP 200 and migration logs showed later migrations completing.
- The login attempt through Playwright could not proceed because Test Mode was disabled; real staff credentials are required. Do not enable demo login or alter security settings just to make a browser test pass.
- A missing uploaded logo returned 404 during browser inspection; it was separate from the database startup errors.
- Earlier user requests to reset/clean business data were not completed because the reset utility’s safety snapshot/trigger verification failed. Do not perform a reset or wipe data unless specifically asked again and the actual target database plus validated backup are clear.
- Some work discussed in this conversation may already exist as uncommitted edits. Check `git status`, inspect files and current DB schema before assuming a feature is absent or reapplying changes.

## Working style for the next AI

1. Treat the business rules in this file as the owner’s intended behavior, but verify existing implementation before changing it.
2. Separate product, service, stock, and bay-job semantics; do not infer work from product/category names.
3. Prefer small, focused fixes and preserve established project UI conventions.
4. For database work, inspect the active DB driver and schema first; keep migrations idempotent and safe on both supported drivers where applicable.
5. For UI/flow bugs, reproduce with Playwright when available, inspect network/API and server logs, and verify the affected business path—not just a successful page response.
6. Do not claim end-to-end verification when authentication or required business data prevented testing.

