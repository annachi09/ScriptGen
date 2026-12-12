/* =====================================================================
   ScriptGen - OUC Atlas data, part 3 (RJ 2026-12-10): one-time charges, services, hierarchy, tariff additions.
   Appends to the lists in parts 1 and 2. Source notes: billing_one_time_charges, contract_services_deep,
   billing_hierarchy_deep, billing_fare_structure. CODE-DERIVED, NOT DB-verified.
   ===================================================================== */
(function () {
  const A = (window.OUC_ATLAS = window.OUC_ATLAS || {});
  const push = (k, arr) => { A[k] = (A[k] || []).concat(arr); };

  push("flows", [
    { id: "otc", title: "One-time charge", lane: "bill", tag: "INCMSBID25", note: "billing_one_time_charges", q: "GccomCalculateOneTimeCharge",
      intro: "Fees, deposits, reconnection charges and quotations. A catalog of charge types with priced periods, billed off-cycle.",
      steps: [
        { t: "The charge type exists", who: "newOTC, newOTCPeriod", d: "A catalog row per charge, then a priced period that points to a calculation module with parameters and blocks, the same structure as a fare.", tb: ["GCCOM_CONCEPT_ASSOCCHARGETYPE", "GCCOM_ONETIME_PERIOD", "GCCOM_ONETIME_CM_PARAMETER", "GCCOM_ONETIME_PARAMETERS_BLOCK"], st: ["GccomCMOTC"] },
        { t: "A process asks for it", who: "GccomCalculateOneTimeCharge", d: "Callers: move-in, deposits, installments, debt transfer, budget plan, net-metering closure, reconnection, irregularities, work-request quotation, generator rental, sale orders.", st: ["calculateBillCharges"] },
        { t: "Online path: priced with tax", who: "calculateOneTimeChargewithTaxes", d: "The period and its module give the amount. Taxes are added by component and the lines are returned.", tb: ["GCCOM_ONETIME_PERIOD"] },
        { t: "Bulk path: a lot file is loaded", who: "INCMSBID20", d: "The lot file fills the lot and its charges. Statuses: loaded, pending, processed, anomalous, in batch.", tb: ["GCCOM_LOT_CHARGES_TOBILL", "GCCOM_CHARGES_TOBILL"], st: ["1000CHASTA", "2000CHASTA"] },
        { t: "The lot is processed", who: "INCMSBID25", d: "Sets the lot to in batch, then runs the calculate-and-conform request per charge. A contracted service billing lock stops the charge.", tb: ["GCCOM_CHARGES_TOBILL"], st: ["6000CHASTA", "CMLOCTY001", "CMLOCEN001"],
          alt: { t: "A charge fails", d: "The charge goes anomalous (4000CHASTA). The rest of the lot continues." } },
        { t: "An off-cycle bill is created", who: "GccomConform", d: "The bill is of off-cycle type and joins the normal notice and collection chain.", tb: ["GCCOM_BILL", "GCCOM_BILLING_CONCEPT"], st: ["TIPFAC0004", "ESTFAC0008"] },
        { t: "The bill is tied to its cause", who: "GCCOM_ONETIME_ASSOC_REFERENCE", d: "One row per bill and reference. A charge lot uses reference type 1600REFTYP.", tb: ["GCCOM_ONETIME_ASSOC_REFERENCE"], st: ["1600REFTYP"], from: "3000CHASTA", to: "billed" },
      ] },
    { id: "addservice", title: "Add or drop a service", lane: "com", tag: "SREQTYP002 / 004", note: "contract_services_deep", q: "ID_PRIMARY_CONTRSERV",
      intro: "A second service on an existing account, and what happens to secondary services when the main one goes.",
      steps: [
        { t: "Add-service request", who: "ADD_SERVICE (SREQTYP002)", d: "Allowed only after compatible earlier requests (checkCompatibilitySRType). It sits under the existing contract and account.", st: ["SREQTYP002"] },
        { t: "New contracted service", who: "doNewMoveInCS", d: "Created pending with its billing service.", tb: ["GCCOM_CONTRACTED_SERVICE", "GCCOM_BILLING_SERVICE"], st: ["ESTSC00001"] },
        { t: "Primary and secondary are linked", who: "associateIdPrimaryContrServ, associateToPrimaryCS", d: "The primary points to itself. A secondary points to its primary. A new primary re-points existing secondary ones.", tb: ["GCCOM_CONTRACTED_SERVICE"], st: ["ID_PRIMARY_CONTRSERV"] },
        { t: "Activation", who: "activateCSWithSecondary", d: "By field order for metered sectors, by scheduled date for non-utility and sanitary. Secondary services follow the primary.", st: ["SERACT0003", "SERACT0004", "ESTSC00002"], from: "ESTSC00001", to: "ESTSC00002" },
        { t: "Drop", who: "dropContractedService", d: "Pending to drop, then dropped. A landlord service goes to sleep. Dropping a main service drops its secondary ones.", st: ["ESTSC00003", "ESTSC00004", "ESTSC00007"], from: "ESTSC00002", to: "ESTSC00004" },
        { t: "Billing service and account", who: "forcedMoveOutProcess", d: "The billing service is dropped. With no live service left the account is switched off.", tb: ["GCCOM_BILLING_SERVICE", "GCCOM_PAYMENT_FORM"], st: ["ESTSF00004", "2000PFOSTS"] },
      ] },
    { id: "hierarchy", title: "Hierarchy: main and child meters", lane: "tech", tag: "INCMSBID90", note: "billing_hierarchy_deep", q: "INCMSBID90",
      intro: "A main meter and child meters. The main usage is shared with the children, so a child cannot be billed before its main is done.",
      steps: [
        { t: "The tree is on the measuring point", who: "ID_MAIN_MP", d: "A child points to its main. The type says which: principal, secondary, control, principal coupled.", tb: ["GCGT_RE_MEASUREMENT_POINT"], st: ["TIPEQM0003", "TIPEQM0002", "ID_MAIN_MP"] },
        { t: "A child waits", who: "GccomSendToBillingControlHelper", d: "When the billing service is secondary, its item is created in the waiting state, not pending.", tb: ["GCCOM_ITEMS_TO_BILL"], st: ["STTOBILL09"], from: "6000STSRED", to: "STTOBILL09" },
        { t: "The main is calculated", who: "INCMSBID05", d: "The main usage is known first.", tb: ["GCGT_RE_READING"], st: ["4000STSRED"] },
        { t: "Usage is distributed", who: "GccomUsgDistribution", d: "Linear or proportional: the children get usage from the main and the remainder is the main's own. Or the main is billed whole, or nothing is shared.", tb: ["GCCOM_ITEMS_TO_BILL", "GCGT_RE_READING"], st: ["DT_MOTHER_USG_TO_SON", "DT_PRINCIPAL_USG", "DT_DO_NOT_DISTRIBUTE"] },
        { t: "The child item is recreated", who: "evaluateAndUpdateReading", d: "The waiting item, its XML and its reading links are deleted, and the child readings are updated, so the child is calculated with the main's data.", tb: ["GCCOM_ITEMS_TO_BILL", "GCCOM_READINGS_ITEMSTOBILL"], st: ["STTOBILL01"], from: "STTOBILL09", to: "STTOBILL01" },
        { t: "Anomalies in the tree", who: "INCMSBID90", d: "Mode 0 resolves child anomalies. Mode 1 resolves main anomalies, only when no child anomaly is pending. Mode 2 handles the rest.", tb: ["GCGT_RE_ANOMALOUS"], st: ["2000ANMSTA", "8600ANMCOD"],
          warn: "A pending anomaly on any child keeps the whole chain waiting. Look there first for a stuck hierarchy." },
        { t: "The bill is created", who: "INCMSBID10", d: "The extractor takes only pending items, so waiting items are never billed early.", tb: ["GCCOM_BILL"], st: ["ESTFAC0008"] },
      ] },
  ]);

  push("machines", [
    { id: "hier", title: "Hierarchy item", col: "GCCOM_ITEMS_TO_BILL.STATUS (child item)", lane: "bill", note: "billing_hierarchy_deep", q: "STTOBILL09",
      intro: "What happens to a child's item while its main is calculated. The child item is deleted and recreated, not moved.",
      nodes: [
        { id: "read", label: "Child reading", sub: "4000STSRED", col: 0, row: 0, kind: "start" },
        { id: "wait", label: "STTOBILL09", sub: "waits for the main", col: 1.4, row: 0, kind: "warn" },
        { id: "dist", label: "Distribution", sub: "GccomUsgDistribution", col: 2.8, row: 0 },
        { id: "pend", label: "STTOBILL01", sub: "pending queue", col: 4.2, row: 0 },
        { id: "bill", label: "STTOBILL07", sub: "billed", col: 5.6, row: 0, kind: "end" },
        { id: "anom", label: "Anomaly", sub: "1000 or 6000ANMSTA", col: 1.4, row: 1.5, kind: "warn" },
        { id: "b90", label: "INCMSBID90", sub: "mode 0, then 1", col: 2.8, row: 1.5 },
      ],
      edges: [
        { f: "read", t: "wait", l: "send to billing" },
        { f: "wait", t: "dist", l: "main is done" },
        { f: "dist", t: "pend", l: "item recreated" },
        { f: "pend", t: "bill", l: "INCMSBID10" },
        { f: "wait", t: "anom", l: "pending anomaly", kind: "weak" },
        { f: "anom", t: "b90", l: "retry", kind: "weak" },
        { f: "b90", t: "dist", l: "released", kind: "weak" },
      ],
      play: ["read", "wait", "dist", "pend", "bill"] },
    { id: "lot", title: "One-time charge lot", col: "GCCOM_LOT_CHARGES_TOBILL.STATUS (CHASTA)", lane: "bill", note: "billing_one_time_charges", q: "CHASTA",
      intro: "A bulk lot of charges. Which codes sit on the lot and which on the single charge was not confirmed.",
      nodes: [
        { id: "1", label: "1000CHASTA", sub: "loaded", col: 0, row: 0, kind: "start" },
        { id: "2", label: "2000CHASTA", sub: "pending process", col: 1, row: 0 },
        { id: "6", label: "6000CHASTA", sub: "in batch process", col: 2, row: 0 },
        { id: "3", label: "3000CHASTA", sub: "processed", col: 3, row: 0, kind: "end" },
        { id: "4", label: "4000CHASTA", sub: "anomalous or error", col: 2, row: 1.4, kind: "warn" },
      ],
      edges: [
        { f: "1", t: "2", l: "INCMSBID20 loaded" }, { f: "2", t: "6", l: "INCMSBID25 picks it" },
        { f: "6", t: "3", l: "bill created" }, { f: "6", t: "4", l: "charge fails", kind: "weak" },
      ],
      play: ["1", "2", "6", "3"] },
  ]);

  push("codes", [
    { f: "Sector", k: "GCCOM_SECTOR (SectorType)", lane: "com", items: [["1", "electricity"], ["2", "gas"], ["3", "water"], ["5", "non-utility"], ["7", "sanitary"]] },
    { f: "Service type", k: "GCCOM_SERVICE_TYPE", lane: "com", items: [["TSERV00001", "service"], ["TSERV00002", "toll"], ["TSERV00003", "deregulated"], ["TSERV00004", "generic"], ["TSERV00005", "installment"], ["TSERV00006", "VAP (value-added)"], ["TSERV00008", "OTC"]] },
    { f: "Service rate type: electricity", k: "SERVICE_RATE_TYPE", lane: "com", items: [["100TYSERRA", "electric"], ["200TYSERRA", "electric non-metered"], ["220TYSERRA", "electric prepaid"], ["330TYSERRA", "eventual"], ["340TYSERRA", "eventual non-metered"]] },
    { f: "Service rate type: water and sanitary", k: "SERVICE_RATE_TYPE", lane: "com", items: [["120TYSERRA", "water"], ["130TYSERRA", "water non-metered"], ["210TYSERRA", "water prepaid"], ["310TYSERRA", "water eventual"], ["320TYSERRA", "eventual non-metered"], ["150TYSERRA", "fire"], ["700TYSERRA", "national water"], ["160TYSERRA", "sewer"], ["140TYSERRA", "sewer non-metered"], ["400TYSERRA", "sanitary"]] },
    { f: "Service rate type: gas and other", k: "SERVICE_RATE_TYPE", lane: "com", items: [["800TYSERRA", "gas"], ["600TYSERRA", "gas non-metered"], ["230TYSERRA", "gas prepaid"], ["350TYSERRA", "gas eventual"], ["360TYSERRA", "eventual non-metered"], ["240TYSERRA", "prepaid telecontrol"], ["250TYSERRA", "amount prepayment"], ["300TYSERRA", "rate"], ["900TYSERRA", "VAPS"], ["950TYSERRA", "payment agreement"]] },
    { f: "Charge lot status", k: "GCCOM_LOT_CHARGES_TOBILL.STATUS", lane: "bill", items: [["1000CHASTA", "loaded"], ["2000CHASTA", "pending process"], ["3000CHASTA", "processed"], ["4000CHASTA", "anomalous or error"], ["6000CHASTA", "in batch process"]] },
    { f: "Bill types of a one-time charge", k: "BILLING_TYPE / BILL_TYPE", lane: "bill", items: [["TIPFAC0004", "off-cycle bill"], ["TFGEN00004", "fees"], ["TFGEN10006", "deposit"], ["TFGEN30010", "budget plan quota"], ["1600REFTYP", "reference: charge lot"]] },
    { f: "Distribution type", k: "GccomUsgDistributionModule", lane: "tech", items: [["DT_MOTHER_USG_TO_SON (1)", "main usage goes to the children"], ["DT_PRINCIPAL_USG (2)", "usage billed on the main"], ["DT_DO_NOT_DISTRIBUTE (3)", "no distribution"]] },
    { f: "Hierarchy errors", k: "RE4000xx, BI0090xx", lane: "tech", items: [["RE400057", "hierarchy error"], ["RE400058", "the supply has an anomalous reading"], ["RE400059", "hierarchy cannot be included (no cycle reading or older period)"], ["RE400060", "cannot be included in the supply"], ["RE400096", "incompatible method"], ["RE400097", "MP nature incompatible with the read mode"], ["RE400098", "MP nature incompatible with the main's nature"], ["RE400099", "incompatible sector"], ["BI009001", "anomaly resolved"], ["BI009002", "resolve error"], ["BI009003", "error getting the MP"], ["BI009004", "error getting usage anomalies"], ["BI009005", "error getting the principal's anomalies"], ["BI009006", "error retrieving reading data"], ["BI009007", "error resolving the usage anomaly"]] },
    { f: "Fare structure", k: "GCCOM_FARE_*", lane: "bill", items: [["IND_OPTATIVE", "optional concept, only if the contract asks"], ["IND_SUBSIDY", "fare has a subsidy"], ["IND_TOU", "time of use"], ["IND_SEASONAL", "seasonal"], ["IND_COMPLEX_RATE", "complex rate"], ["IND_BLOCKED", "fare blocked"], ["IND_BILLING_HELD", "billing held"]] },
  ]);

  push("traps", [
    { t: "A fare has no price", looks: "A price and a fixed charge sit on the fare.", is: "The fare is a tree: period, concept, calculation module, parameters and blocks. Prices live in the module's blocks. Contract overrides exist but hold 0 rows.", lane: "bill", q: "GCCOM_FARE_CM" },
    { t: "Taxes are the biggest table", looks: "GCCOM_TAX is a big table.", is: "GCCOM_TAX has one row. The link of tax lines to base lines, GCCOM_TAX_BILLINGCONCEPT, has about 122 million.", lane: "bill", q: "GCCOM_TAX" },
    { t: "A hierarchy waits on its children too", looks: "A main meter is billed as soon as it is calculated.", is: "A pending anomaly on any child keeps the chain waiting. INCMSBID90 mode 1 skips a main while a child anomaly is pending.", lane: "tech", q: "INCMSBID90" },
    { t: "A waiting child item is deleted, not moved", looks: "STTOBILL09 turns into 01 when the main is done.", is: "The waiting item, its XML and its reading links are deleted and the child is recalculated with the main's data.", lane: "bill", q: "STTOBILL09" },
    { t: "Sanitary and non-utility skip checks", looks: "All services need a field order.", is: "Non-utility (5) and sanitary (7) are excluded from the place-type check and activate by scheduled date when there is no field order.", lane: "com", q: "SERACT0004" },
    { t: "One-time charges are a separate catalog", looks: "A fee is a line on the fare.", is: "It has its own catalog, periods, modules and a bill of off-cycle type, tied back through GCCOM_ONETIME_ASSOC_REFERENCE.", lane: "bill", q: "GCCOM_ONETIME" },
  ]);

  push("batches", [
    { area: "One-time charges", lane: "bill", items: [
      ["INCMSBID20", "GccomReceiveOTCLotFileMain", "receives and loads the charge lot file"],
      ["INCMSBID25", "GccomOTCLotProcessBatchMain", "processes the lots and creates off-cycle bills"],
    ] },
  ]);

  push("glossary", [
    ["CM", "Calculation module: the Java class that prices one concept of a fare (GCCOM_FARE_CM)."],
    ["Concept", "A billing line type (GCCOM_CONCEPTS_MASTER): charge, tax, subsidy, minimum."],
    ["Fared concept", "A concept inside a fare period (GCCOM_FARED_CONCEPT)."],
    ["Block", "A tier of a price: from-range, to-range, price (GCCOM_FARE_PARAMETER_BLOCKS)."],
    ["VAP", "Value-added service (TSERV00006)."],
    ["Eventual", "A temporary service: rate types 310 to 360."],
    ["Primary / secondary CS", "The main contracted service and the ones that follow it (ID_PRIMARY_CONTRSERV)."],
    ["CHASTA", "Status family of a one-time charge lot."],
  ]);
})();
