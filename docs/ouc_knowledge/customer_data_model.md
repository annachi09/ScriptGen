# OUC knowledge - Customer data model: customer, account, contract, supply

Source: CencoClaw (Minsait AI), 2026-12-10. Read from the PRE dictionary foreign keys and Java constants. **Not DB-verified.** The lookup row values are not in the dictionary, so meanings come from Java constants and comments.

## Chain of keys (all in `OUC_COMMON_ADMIN`)

```
GCCD_RELATIONSHIP.ID_RELATIONSHIP (customer)
  = GCCOM_PAYMENT_FORM.ID_CUSTOMER (account)
GCCOM_PAYMENT_FORM.ID_PAYMENT_FORM
  = GCCOM_CONTRACT.ID_PAYMENT_FORM
  = GCCOM_CONTRACTED_SERVICE.ID_PAYMENT_FORM
GCCOM_CONTRACT.ID_CONTRACT = GCCOM_CONTRACTED_SERVICE.ID_CONTRACT
GCCOM_CONTRACTED_SERVICE.ID_SECTOR_SUPPLY = GCCOM_SECTOR_SUPPLY.ID_SECTOR_SUPPLY
GCCOM_SECTOR_SUPPLY.ID_SUPPLY = GCCOM_SUPPLY.ID_SUPPLY
GCCOM_SUPPLY.ID_RELATIONSHIP = GCCD_RELATIONSHIP.ID_RELATIONSHIP
```

- Chain in words: customer -> account -> contracted service -> sector supply -> supply.
- `GCCOM_SECTOR_SUPPLY` is the per-service supply point. `GCCOM_SUPPLY` is the physical supply above it.
- `GCCOM_SUPPLY.ID_RELATIONSHIP` is a second link back to the customer. It can differ from the account holder.
- `GCCOM_CONTRACTED_SERVICE` carries both `ID_PAYMENT_FORM` and `ID_CONTRACT`. `GCCOM_CONTRACT` also carries `ID_PAYMENT_FORM`.
- The first link (`ID_CUSTOMER` to `ID_RELATIONSHIP`) is validated by the maintenance team.

## Key columns

| Table | Key columns |
|---|---|
| `GCCD_RELATIONSHIP` (customer) | `ID_RELATIONSHIP`, `CUSTOMER_NAME`, `DOC_NUMBER`, `IND_DECEASED`, `DROP_DATE` |
| `GCCOM_PAYMENT_FORM` (account) | `ID_PAYMENT_FORM`, `ID_CUSTOMER`, `REFERENCE`, `PF_STATUS`, `ID_COLL_BY_ACCOUNT` |
| `GCCOM_CONTRACT` | `ID_CONTRACT`, `ID_PAYMENT_FORM`, `STATUS`, `FROM_DATE`, `END_DATE` |
| `GCCOM_CONTRACTED_SERVICE` | `ID_CONTRACTED_SERVICE`, `ID_PAYMENT_FORM`, `ID_CONTRACT`, `ID_SECTOR_SUPPLY`, `STATUS`, `NISC`, `ID_OFFERED_SERVICE` |
| `GCCOM_SECTOR_SUPPLY` | `ID_SECTOR_SUPPLY`, `ID_SUPPLY`, `NISS`, `SECTOR_SUPPLY_STATUS`, `ID_SECTOR` |
| `GCCOM_SUPPLY` | `ID_SUPPLY`, `ID_ADDRESS`, `SUPPLY_STATUS`, `ID_RELATIONSHIP` |

- `NISC` = identifier of the contracted service. `NISS` = identifier of the sector supply. The full expansions are not confirmed (open item).

## Status code families

All lookup tables are in `OUC_COMMON_ADMIN` with columns `COD_DEVELOP`, `COD_USER`, `NAME_TYPE`.

### Account status: `GCCOM_PAYMENT_FORM.PF_STATUS`

- Lookup: `GCCOM_PAYMENTFORM_STATUS` (2 rows). Code suffix `PFOSTS`.
- `1000PFOSTS` = active.
- `2000PFOSTS` = inactive.
- **Literal conflict settled by the code:** `OnlineCollectionHelper` line 336 declares `2000PFSTS` (no O). It is a one-off variant. At least 7 other places use `2000PFOSTS`. So `2000PFOSTS` is the one to trust; the DB check should confirm.

### Contract status: `GCCOM_CONTRACT.STATUS`

- Lookup: `GCCOM_CONTRACT_STATUS` (6 rows). Prefix `ESTCO`.
- `ContractHelper` derives the contract status from the contracted-service statuses, so the codes mirror `ESTSC`.

| Code | Meaning | Comes from contracted-service status |
|---|---|---|
| `ESTCO00001` | pending (new contract) | `ESTSC00001` |
| `ESTCO00002` | active | `ESTSC00002` |
| `ESTCO00003` | pending to drop | `ESTSC00003` |
| `ESTCO00004` | drop | `ESTSC00004` |
| `ESTCO00005` | cancelled | `ESTSC00005` |
| `ESTCO00006` | drop with service providing | `ESTSC00006` |
| `ESTCO00007` | sleep | `ESTSC00007` |

- 7 codes in Java against 6 rows in the lookup. Which code is missing in the DB is not known.

### Contracted-service status: `GCCOM_CONTRACTED_SERVICE.STATUS`

- Lookup: `GCCOM_CONTRACT_SERV_STATUS` (6 rows). Java constant `CoConstants.ContractedServiceStatus`. Prefix `ESTSC`.
- `ESTSC00001` pending; `ESTSC00002` active; `ESTSC00003` pending to drop; `ESTSC00004` drop; `ESTSC00005` cancelled; `ESTSC00006` drop with service providing.
- `ESTSC00007` = "sleep" in the enum, "suspended" in other classes. The maintenance team validates that suspended services have `STATUS = 'ESTSC00007'`.
- Also 7 codes in Java against 6 rows.

### Sector supply status: `GCCOM_SECTOR_SUPPLY.SECTOR_SUPPLY_STATUS`

- Lookup: `GCCOM_SECTOR_SUPPLY_STATUS` (6 rows). Two code families appear in Java:
  - `*SSSTAT`: `1000SSSTAT` pending (`SS_PENDING`, `PENDING_CONTRACT`); `2000SSSTAT` active; `3000SSSTAT` inactive (`WfSupplyDeactivationHelper`); `6000SSSTAT` shut off; `9999SSSTAT` default when a supply is created.
  - `ESTSS00002`: contracted (`GcgtNsSupplyMaintenance`).
- Which family the lookup table really holds is not verified.

### Supply status: `GCCOM_SUPPLY.SUPPLY_STATUS`

- Lookup: `GCCOM_SUPPLY_STATUS` (3 rows).
- No literal code for this column was found in the Java; it is set from the value in the request (`GcgtNsSupplyHelper`).
- `SUPPLY_STATUS_BY_DEFECT = 9999SSSTAT` (in `GcgtNsNewSupplyService`) is the sector-supply default. It is not confirmed that it also applies to this column.

## Checks to run in the DB (use "Verify against DB" in the All About OUC menu)

- Whether the `GCCOM_CONTRACT_STATUS` and `GCCOM_CONTRACT_SERV_STATUS` lookups have 6 rows and which `ESTCO`/`ESTSC` code is missing.
- Which code family `GCCOM_SECTOR_SUPPLY_STATUS` holds, and the 3 rows of `GCCOM_SUPPLY_STATUS`.
- Whether any production row breaks the chain (for example a contracted service with a null `ID_SECTOR_SUPPLY`). The dictionary shows constraints, not data.
