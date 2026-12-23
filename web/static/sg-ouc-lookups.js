/* =====================================================================
   ScriptGen - OUC code -> description lookups (RJ 2026-12-21, 22:07: "always display the description not the code, in the
   app"). Read live on 2026-12-21 from the lookup tables behind the codes (English text from GCTS_DICTIONARY, else the
   table's own NAME_TYPE / DESCRIPTION):
     read_status   OUC_COMMON_ADMIN.GCGT_RE_READ_STATUS          (GCGT_RE_READING.READ_STATUS)
     no_read_code  OUC_COMMON_ADMIN.GCGT_RE_NO_READ_CODE         (GCGT_RE_READING.NO_READ_CODE)
     usage_type    OUC_COMMON_ADMIN.GCCOM_CONSUM_TYPE            (GCGT_RE_READING.USAGE_TYPE)
     reading_type  OUC_COMMON_ADMIN.GCGT_RE_READING_TYPE         (GCGT_RE_READING.READING_TYPE)
     mp_status     OUC_COMMON_ADMIN.GCGT_RE_MEASURE_POINT_STATUS (GCGT_RE_MEASUREMENT_POINT.STATUS)
     mp_type       OUC_COMMON_ADMIN.GCGT_RE_MP_TYPE              (GCGT_RE_MEASUREMENT_POINT.MP_TYPE)
     ss_status     OUC_COMMON_ADMIN.GCCOM_SECTOR_SUPPLY_STATUS   (GCCOM_SECTOR_SUPPLY.SECTOR_SUPPLY_STATUS)
   Cosmetic clean-up only: the "NRDCODnnnn - " prefix that repeats the code is dropped, Spanish names are translated,
   obvious typos fixed. Use: sgLabel("read_status", "7000STSRED") -> "Billed" (unknown code -> the code itself); the code stays in the tooltip.
   Lookup tables rarely change; to refresh, re-run the SELECT COD_DEVELOP, COALESCE(dictionary text, NAME_TYPE) per table.
   Loaded early in index.html so every page can use it.
   ===================================================================== */
(function () {
  const L = {
    read_status: { "0500STSRED": "Pending Read", "0600STSRED": "Reading pending Backup", "1000STSRED": "Available", "1500STSRED": "Pending Curve Treatment",
      "3000STSRED": "Processing reading", "4000STSRED": "Calculated usage", "5000STSRED": "Anomalous usage", "6000STSRED": "Sent to bill",
      "7000STSRED": "Billed", "7001STSRED": "UAU - Billed", "8000STSRED": "Terminated Not Billed", "9000STSRED": "Pending validation" },
    no_read_code: { "CODINC009": "Dirty meter", "INCCAMPME": "Medidor encontrado", "INCCPRESEC": "Resecuenciar medidor", "MEDOBSOLET": "Medidor obsoleto",
      "NRDCOD0078": "Multiplier not on sheet - With Reading", "NRDCOD0079": "Multiplier not on sheet - No Reading", "0000NRDCOD": "No exception",
      "0030NRDCOD": "Demolished House", "0060NRDCOD": "Empty House Interior Meter", "0100NRDCOD": "Retired Service", "0140NRDCOD": "Provided Reading",
      "0200NRDCOD": "Broken Numbers", "0240NRDCOD": "Normal - Normal", "0280NRDCOD": "No reading – Alleged Fraud", "0320NRDCOD": "Low Usage – Defect for review",
      "0330NRDCOD": "Low Usage – Broken Meter", "0340NRDCOD": "Alleged Fraud", "0350NRDCOD": "High Usage - Excess", "0360NRDCOD": "High Usage - Drain",
      "0370NRDCOD": "Equal – Zero Usage", "0380NRDCOD": "Equal – Zero Seasonal Usage", "0390NRDCOD": "Equal – Zero Usage not Inhabited",
      "0400NRDCOD": "Equal – Zero Usage for Review", "0410NRDCOD": "Illogical – Indicator Rollover", "0431NRDCOD": "Direct Connection", "0431NRDCOx": "Direct Connection",
      "0500NRDCOD": "Self-Reader", "0432NRDCOD": "Without reading - Telemeasure", "0436NRDCOD": "Internal Measurement of the device", "0433NRDCOD": "No reading - APP",
      "0437NRDCOD": "Estimated MDM", "0438NRDCOD": "Without reading - MDM", "0439NRDCOD": "Error getting readings", "0440NRDCOD": "MDM error: Structure error",
      "0441NRDCOD": "MDM error: Communication error", "0442NRDCOD": "MDM error: Invalid data", "0443NRDCOD": "Error, measuring point does not exist",
      "0444NRDCOD": "Error, meter does not exist", "0445NRDCOD": "Error, incoherent device-measuring point association", "0446NRDCOD": "Previously updated reading",
      "0447NRDCOD": "Reading date out of range", "0448NRDCOD": "Error getting delay readings tolerance parameter", "0449NRDCOD": "Error, incompatible consum type",
      "0450RDCOD": "Error, wrong number of decimals", "0451RDCOD": "Error, wrong number of dials", "0452NRDCOD": "Missing readings for sector supply",
      "0453NRDCOD": "Access impossibility", "0454NRDCOD": "Manipulated Meter", "0455NRDCOD": "Bad condition", "0456NRDCOD": "Bad condition meter box",
      "0457NRDCOD": "Manipulated Meter", "0458NRDCOD": "Incorrect sequence within the itinerary", "0459NRDCOD": "Re Sequencing", "0460NRDCOD": "Modify Meter",
      "0461NRDCOD": "New Meter", "NRDCOD0001": "Meter stopped", "NRDCOD0002": "Faulty meter", "NRDCOD0003": "Interference", "NRDCOD0004": "Meter exchanged",
      "NRDCOD0005": "Change of customer", "NRDCOD0006": "Premises vacant", "NRDCOD0007": "Advanced reading on disconnected meter", "NRDCOD0008": "Meter removed",
      "NRDCOD0009": "Change in address of premises", "NRDCOD0010": "Customer in wrong route", "NRDCOD0011": "Meter located not on route",
      "NRDCOD0012": "New special instructions", "NRDCOD0013": "Meter location amendment", "NRDCOD0014": "Change in use of premises", "NRDCOD0015": "Delete instructions",
      "NRDCOD0016": "Present reading less", "NRDCOD0017": "Direct supply - no meter", "NRDCOD0018": "Access refused", "NRDCOD0019": "Unusual consumption",
      "NRDCOD0020": "No consumption", "NRDCOD0022": "Meter not turned", "NRDCOD0023": "Meter not clear", "NRDCOD0024": "Change account from area to area",
      "NRDCOD0025": "Meter No. is different", "NRDCOD0026": "Meter without number", "NRDCOD0027": "Abandoned premises", "NRDCOD0028": "Meter turned",
      "NRDCOD0029": "Supply is Disconnected", "NRDCOD0030": "Meter obstructed", "NRDCOD0031": "Broken or missing seal", "NRDCOD0033": "Meter going reverse",
      "NRDCOD0034": "Meter broken", "NRDCOD0036": "Meters room locked", "NRDCOD0037": "Meter box damaged", "NRDCOD0038": "Meter box lock defective",
      "NRDCOD0039": "Moisture on meter glass", "NRDCOD0041": "Meter leak", "NRDCOD0042": "Meter location not found", "NRDCOD0043": "Meter buried",
      "NRDCOD0045": "Barrier exist", "NRDCOD0046": "No water meter in premises", "NRDCOD0047": "Only one water meter", "NRDCOD0048": "Meter box full of water",
      "NRDCOD0049": "Meter upside down", "NRDCOD0050": "Amend walk order", "NRDCOD0901": "Reading not realised (no visit)",
      "NRDCOD0902": "Post card for electricity and water readings", "NRDCOD0904": "Reading exceeded number of digits of meter",
      "NRDCOD0051": "Faulty meter - With Reading", "NRDCOD0052": "Interference - With Reading", "NRDCOD0053": "Change of customer - No Reading",
      "NRDCOD0054": "Change in address of premises - No Reading", "NRDCOD0055": "Customer in wrong route - No Reading", "NRDCOD0056": "Meter located not on route - With Reading",
      "NRDCOD0057": "New special instructions - No Reading", "NRDCOD0058": "Meter location amendment - No Reading", "NRDCOD0059": "Delete instructions - No Reading",
      "NRDCOD0060": "Meter not clear - No Reading", "NRDCOD0061": "Meter No. is different - No Reading", "NRDCOD0062": "Meter without number - No Reading",
      "NRDCOD0063": "Supply is Disconnected - With Reading", "NRDCOD0064": "Meter obstructed - With Reading", "NRDCOD0065": "Broken or missing seal - No Reading",
      "NRDCOD0066": "Meter going reverse - No Reading", "NRDCOD0067": "Meter broken - With Reading", "NRDCOD0069": "Meters room locked - With Reading",
      "NRDCOD0070": "Meter box damaged - With Reading", "NRDCOD0071": "Meter box lock defective - With Reading", "NRDCOD0072": "Moisture on meter glass - No Reading",
      "NRDCOD0073": "Meter leak - No Reading", "NRDCOD0074": "Meter buried - With Reading", "NRDCOD0075": "Barrier exist - With Reading",
      "NRDCOD0076": "Meter box full of water - No Reading", "NRDCOD0077": "Meter upside down - With Reading", "NRDCOD0080": "MDM error: Zero Reading",
      "NRDCOD0081": "MDM error: Reading timestamp is not matching with billing date", "NRDCOD0082": "MDM error: Meter is not ready for telemetry reading",
      "NRDCOD0083": "MDM error: No Read from AMS & ISD DB", "NRDCOD0084": "MDM error: AMS Estimated readings", "NRDCOD0085": "MDM error: code 1-11802-10475",
      "NRDCOD0086": "MDM error: code 1-11802-10451", "NRDCOD0087": "MDM error: code 1-11802-10890", "NRDCOD0088": "MDM error: code 1-11802-10856",
      "NRDCOD0089": "MDM error: code 1-11802-10403", "NRDCOD0090": "MDM error: code 1-11802-10452", "NRDCOD0091": "MDM error: code 1-11801-11803",
      "NRDCOD0092": "MDM error: code 1-11802-10511", "NRDCOD0093": "MDM error: code 1-11801-11803", "NRDCOD0094": "Unknown MDM error",
      "NRDCOD0095": "Contracting Reading Estimated" },
    usage_type: { TPCONS0001: "Active Energy", TPCONS0002: "Reactive Energy", TPCONS0003: "Power", TPCONS0005: "Gas", TPCONS0006: "Water",
      TPCONS0011: "Reactive - Peak", TPCONS0012: "Reactive - Plain", TPCONS0013: "Reactive - Valley", TPCONS0014: "Power - Peak", TPCONS0016: "Power - Plain",
      TPCONS0017: "Power - Valley", TPCONS0020: "Active - Peak", TPCONS0021: "Active - Plain", TPCONS0022: "Active - Valley", TPCONS0023: "Power KVA",
      TPCONS0024: "Demand KW", TPCONS0027: "Auxiliary Active Energy", TPCONS0028: "Total Energy", TPCONS1001: "Active Energy - Hourly Curve",
      TPCONS1002: "Active Energy - Quarter-hourly Curve", TPCONS1003: "Active Energy - Daily Curve", TPCONS1004: "Reactive Energy - Quarter-hourly Curve",
      TPCONS1005: "Reactive Energy - Daily Curve", TPCONS1006: "Reactive Energy - Hourly Curve", TPCONS1007: "Power - Quarter-hourly Curve",
      TPCONS1008: "Power - Daily Curve", TPCONS1009: "Power - Hourly Curve", TPCONS1010: "Injected Active Consumption", TPCONS1011: "Net Active Consumption",
      TPCONS1012: "Excess of injected active consumption", TPCONS1013: "Injected Tip Consumption", TPCONS1014: "Net Tip Consumption",
      TPCONS1015: "Excess of injected Tip consumption", TPCONS1016: "Injected Plain Consumption", TPCONS1017: "Net Plain Consumption",
      TPCONS1018: "Excess of injected Plain consumption", TPCONS1019: "Valley Injected Consumption", TPCONS1020: "Valley Net Consumption",
      TPCONS1021: "Valley Excess of injected consumption" },
    mp_status: { "0000STAMPO": "Non-existent", "1000STAMPO": "Connected", "2000STAMPO": "Disconnected", "3000STAMPO": "Inactive" },
    ss_status: { "1000SSSTAT": "Pending Contracting", "2000SSSTAT": "Active", "3000SSSTAT": "Inactive", "4000SSSTAT": "Removed", "5000SSSTAT": "Blocked",
      "6000SSSTAT": "Definitive Cut" },
    mp_type: { TIPEQM0001: "Normal", TIPEQM0002: "Secondary", TIPEQM0003: "Main", TIPEQM0004: "Control", TIPEQM0005: "Main coupled" },
    reading_type: { TIPTL00001: "Installation", TIPTL00002: "Removal", TIPTL00003: "Cycle", TIPTL00004: "Control", TIPTL00005: "Direct Connection",
      TIPTL00006: "Out Of Cycle", TIPTL00007: "Usage Adjustment", TIPTL00009: "Off Season Adjustment", TIPTL00010: "Disconnection", TIPTL00011: "Reconnection",
      TIPTL00012: "Prepayment", TIPTL00014: "Prepayment Control", TIPTL00015: "Net Adjustment", TIPTL00016: "Credit Adjustment", TIPTL00017: "Distribution",
      TIPTL00018: "Sale of Water" },
  };
  window.SG_LOOKUPS = L;
  /** Description of an OUC code (the code itself when unknown / empty string for none). */
  window.sgLabel = (kind, code) => (code == null || code === "" ? "" : (L[kind] && L[kind][code]) || String(code));
})();
