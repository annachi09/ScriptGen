# OUC knowledge - Customer service: sales orders (gccc/sales)

Source: CencoClaw (Minsait AI), 2026-12-10. Code-derived, **not DB-verified**. `GCCC_SALE_ORDERS` has 0 rows in PRE and there are no EWA classes for it, so this feature may be unused at EWA.

## What it is

- A sales order is the sale of one-off products to an account, delivered by the office or to an address. It is billed straight away as a one-time charge.
- No link to work orders was found. No `gctm` class references the sales order. The class `newOSAltaVentas` (gccc/cf) is a service-object registration, not a sales order.

## Tables

- `OUC_ADMIN.GCCC_SALE_ORDERS` (0 rows in PRE): `ID_SALE_ORDER`, `SALE_ORDER_CODE`, `ID_PAYMENT_FORM`, `ORDER_DATE`, `DELIVERY_DATE` (scheduled), `EFFECT_DELIV_DATE` (actual), `COD_DELIVERY_METHOD`, `COD_PAYMENT_METHOD`, `ID_ADDRESS_POS`, `ID_ADDRESS_DELIVERY`, `ID_EMPLOYEE`, `ID_OFFICE`, `ITEMS`, `TOTAL_AMOUNT`, `COMMENTS`, `DROP_DATE`, `COD_DROP_REASON`.
- Lookups: `GCCC_DELIVERY_METHODS` (2), `GCCC_SO_DROP_REASONS` (2), `GCCOM_STATEMENT_GENERATE_TYPE` (the payment-method FK).
- Billing link: `GCCOM_ONETIME_ASSOC_REFERENCE` (463,191 rows: `ID_BILL`, `ID_REFERENCE`, `REFERENCE_TYPE`, `REF_AMOUNT`) holds the link between a sales order and its bill. Pricing comes from the `GCCOM_ONETIME_*` tables (period, parameters block, rate area).

## Status and type codes

- **There is no status or type column.**
- Cancelled = `DROP_DATE` is set (with `COD_DROP_REASON`).
- Delivered = `EFFECT_DELIV_DATE` is set.
- Codes in the Java:
  - Reference type `2500REFTYP` (sale, `SALE_ORDER_REF`): the key to the order's bills in `GCCOM_ONETIME_ASSOC_REFERENCE`.
  - Account message type `2000MSGTYP` with code `SALEORD001`: shows the order on the account (`ResolveMessageManager` composes the text).
- No delivery-method or drop-reason literal codes appear in the Java. The lookup rows are not in the dictionary.

## Web actions (`SaleOrdersServlet`, classes `isf.domain.gccc.sales`)

- `newSaleOrder`, `modifySaleOrder` (delivery date and comments), `cancelSaleOrder`.
- `calculateOtcBySaleOrderService` (price quote), `saleOrderProductList` (products and concepts).
- Web screens: `gccc/sales/newso`, `management`, `search`.

## Connection to billing

- `newSaleOrder`:
  1. Inserts the order and generates `SALE_ORDER_CODE`.
  2. Adds the `SALEORD001` message to the account.
  3. Calls `GccomCalculateOneTimeCharge.calculateOneTimeChargewithtaxesAndConformBill` with the order as the reference.
  4. That creates the bill immediately. The order's `TOTAL_AMOUNT` is the notice total (`GCCB_NOTICE`).
  - The request lists concepts (`COD_CONCEPT`, `ID_OTC`, `ID_CALCULATION_MODULE`, quantity), plus an optional approver user and profile.
- `cancelSaleOrder`:
  1. Sets `DROP_DATE` and the reason.
  2. Calls `GccomSaleOrderRebillingHelper.cancelSaleOrder`.
  3. That finds the order's bills through `GCCOM_ONETIME_ASSOC_REFERENCE` and opens a rebilling activity that cancels those bill notes.
- Collections: `OnlineCollectionHelper.isSaleOrderBill` recognizes bills from a sales order when allocating payments. What it changes was not read.

## Error codes

- `SaleOrderHelper`: -1 create, -2 billing conform, -3 update, -5 print notice, -6 cancel.
- `CalculateOtcBySaleOrderHelper`: -1 invalid request, -2 no concept, -3 one-time calculation, -4 concept master.
- Messages are in bundles not in the checkout.

## Not verified

- Whether EWA uses sales orders at all.
- The lookup row values.
- What `isSaleOrderBill` changes in collections.
