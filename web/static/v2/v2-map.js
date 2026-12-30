/* =====================================================================
   ScriptGen Menu v2 - the structure (RJ 2026-12-10)
   "create a v2 structure prototype, dont touch the original, in the v2 we will play how to best display the menu and
   groupings as well as the naming of the functionalities ... the goal is to make them organized and all tools/menu
   that are related are compact together"

   This file is DATA ONLY - edit it to play with the structure; v2.js renders whatever is here.

   Model (3 levels):
     SECTION  = an area of work, named by the problem it covers (Readings & Hierarchies, Bill Issuance, ...)
     TOOL     = one entry in the sidebar - a job you do (Pending Bills, Reading Backlog, ...)
     VIEW     = one tab of a tool. A view points at a REAL classic page + tab: {page, attr, val}.
                A tool may collect views from several classic pages (e.g. Sanitary Billing Blocks takes the
                sanitary tab of Wrong Stuck in Hierarchy, the sanitary tab of Double ITB and the SR quick fix),
                so related functions sit together even when the classic menus split them.
   Rules used for names: Title Case, says the problem (not "Wrong" / "DOUBLE" / "Case N"), <= 4 words, acronyms
   kept only where the team uses them (NISS, ITB, SR, TNB, RCCS, EFTS); classic name kept in `legacy` and searchable.
   Descriptions: one line, starts with what you get, ends with what you can do about it.
   ===================================================================== */
(function () {
  // Lucide-style 24x24 line icons (stroke = currentColor). Same set as the classic sidebar (navx.js) + a few new.
  const ICONS = {
    home: '<path d="m3 9 9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
    overview: '<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>',
    gauge: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    readingedit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
    backlog: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
    calx: '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/><path d="m14 14-4 4M10 14l4 4"/>',
    hierarchy: '<rect x="16" y="16" width="6" height="6" rx="1"/><rect x="2" y="16" width="6" height="6" rx="1"/><rect x="9" y="2" width="6" height="6" rx="1"/><path d="M5 16v-3a1 1 0 0 1 1-1h12a1 1 0 0 1 1 1v3M12 12V8"/>',
    plug: '<path d="M12 22v-5M9 8V2M15 8V2M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="m9 10 2 2 4-4"/>',
    receipt: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 8h8M8 12h8M8 16h5"/>',
    hourglass: '<path d="M5 22h14M5 2h14"/><path d="M17 22v-4.17a2 2 0 0 0-.59-1.42L12 12l-4.41 4.41A2 2 0 0 0 7 17.83V22"/><path d="M7 2v4.17a2 2 0 0 0 .59 1.42L12 12l4.41-4.41A2 2 0 0 0 17 6.17V2"/>',
    check: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>',
    copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
    calclock: '<path d="M21 7.5V6a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h3.5"/><path d="M16 2v4M8 2v4M3 10h5"/><circle cx="16" cy="16" r="6"/><path d="M16 14v2l1 1"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4M12 17h.01"/>',
    scale: '<path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="m2 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z"/><path d="M7 21h10M12 3v18M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2"/>',
    repeat: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    drop: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
    dropoff: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/><path d="m4 4 16 16"/>',
    percent: '<path d="M19 5 5 19"/><circle cx="6.5" cy="6.5" r="2.5"/><circle cx="17.5" cy="17.5" r="2.5"/>',
    compare: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7M11 18H8a2 2 0 0 1-2-2V9"/>',
    block: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
    bolt: '<path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/><path d="M17 17h4m-2-2 2 2-2 2"/>',
    power: '<path d="M12 2v6"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/><rect x="5" y="8" width="14" height="8" rx="2"/><path d="M9 12h6"/>',
    card: '<rect width="20" height="14" x="2" y="5" rx="2"/><path d="M2 10h20"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/><path d="m16 11 2 2 4-4"/>',
    ticket: '<path d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"/><path d="M13 5v2M13 17v2M13 11v2"/>',
    bars: '<path d="M3 3v18h18"/><path d="M18 17V9M13 17V5M8 17v-3"/>',
    pulse: '<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    table: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M3 9h18M3 15h18M9 3v18"/>',
    sql: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 1 1 3 3L12 15l-4 1 1-4Z"/>',
    script: '<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/><path d="M14 2v6h6"/><path d="m10 13-2 2 2 2"/><path d="m14 17 2-2-2-2"/>',
    history: '<path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l4 2"/>',
    sparkle: '<path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/>',
    brain: '<circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
    docs: '<path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
    usage: '<path d="M21.21 15.89A10 10 0 1 1 8 2.83"/><path d="M22 12A10 10 0 0 0 12 2v10z"/>',
    sliders: '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    map: '<path d="M14.1 6 9.9 4 3 7v13l6.9-3 4.2 2L21 16V3z"/><path d="M9.9 4v13M14.1 6v13"/>',
    // section icons
    s_readings: '<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>',
    s_issuance: '<path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z"/><path d="M8 9h8M8 13h6"/>',
    s_accuracy: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    s_sanitary: '<path d="M12 22a7 7 0 0 0 7-7c0-2-1-3.9-3-5.5s-3.5-4-4-6.5c-.5 2.5-2 4.9-4 6.5C6 11.1 5 13 5 15a7 7 0 0 0 7 7z"/>',
    s_accounts: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
    s_insights: '<path d="M3 3v18h18"/><path d="m19 9-5 5-4-4-3 3"/>',
    s_workbench: '<path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/>',
    s_admin: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  };

  // v(id, label, desc, page, attr, val, legacy)  -> one view (tab) of a tool
  const v = (id, label, desc, page, attr, val, legacy) => ({ id, label, desc, page, attr: attr || "", val: val || "", legacy: legacy || "" });

  const SECTIONS = [
    {
      id: "readings", name: "Readings & Hierarchies", short: "Readings", color: "#10b981", icon: "s_readings",
      desc: "Meter readings and main / secondary hierarchies - check, correct and release them so the items to bill can be calculated.",
      tools: [
        { id: "reading-editor", name: "Reading Editor", icon: "readingedit",
          desc: "Look up a NISS or account and correct a reading's value, date, type or status - update and rollback script included.",
          legacy: ["Reading Validation/Modif", "Reading Validation"], keywords: "modify validate niss",
          views: [v("main", "Reading Editor", "", "readingvalidation")] },
        { id: "reading-backlog", name: "Reading Backlog", icon: "backlog",
          desc: "Readings that are stuck before billing: waiting validation, never billed, active / reactive out of step.",
          legacy: ["Reading Discrepancies"], keywords: "pending validation unbilled reactive",
          views: [
            v("pending", "Awaiting Validation", "Readings pending validation for more than 3 days (last 6 months).", "readingshub", "data-rdisc-sub", "pending", "Readings Hub › Pending validation > 3 days"),   // RJ 2026-12-21 Reading Discrepancies merged into Readings Hub
            v("unbilled", "Never Billed", "Readings that never reached a bill.", "readingshub", "data-rdisc-sub", "unbilled", "Readings Hub › Unbilled readings"),
            v("actreact", "Active vs Reactive", "Same supply, period and date: one of active / reactive sent to bill, the other anomalous.", "readingshub", "data-rdisc-sub", "actreact", "Readings Hub › Active / reactive: sent vs anomalous"),
          ] },
        { id: "reading-dates", name: "Reading Date Mismatch", icon: "calx",
          desc: "Readings whose dates do not match their billing period - detect them and build the full correction script.",
          legacy: ["DIFF DATES Anomaly", "Diff Dates Anomalies"], keywords: "diff dates anomaly date",
          views: [
            v("detect", "Detect All", "Open billing / reading date anomalies system-wide.", "dateanomaly", "data-da-sub", "detectall", "Detect All"),
            v("single", "Fix 1-3 NISS", "Build the correction for one to three NISS, step by step.", "dateanomaly", "data-da-sub", "single", "1-3. Single NISS"),
            v("batch", "Batch Fix", "Correct a list of NISS in one run.", "dateanomaly", "data-da-sub", "batch", "Batch"),
            v("history", "Fix History", "Corrections already generated.", "dateanomaly", "data-da-sub", "history", "History"),
          ] },
        { id: "hierarchies", name: "Hierarchies", icon: "hierarchy",
          desc: "Main / secondary hierarchies that hold billing: pending mains, coupled distribution, secondaries stuck after the main was billed.",
          legacy: ["Hierarchy Analysis", "Wrong Stuck in Hierarchy ITB", "Stuck Hierarchy ITBs"], keywords: "primary secondary main stuck itb sttobill09",
          views: [
            v("pending", "Pending Mains", "Main points still pending - each secondary's readings and consumption.", "hierarchy", "data-hier-sub", "pending", "Pending primaries"),
            v("coupled", "Coupled Distribution", "Distribution readings on Main coupled points.", "hierarchy", "data-hier-sub", "coupleddist", "Distribution on Main coupled"),
            v("networks", "Networks (Billed to Main)", "Every main billed by difference to the main supply (module 1130) with all its secondaries, saved locally with a network number - filter by status.", "hierarchy", "data-hier-sub", "networks", "Hierarchy Analysis › Networks (difference billed to main)"),   // RJ 2026-12-21
            v("stuck", "Stuck After Main Billed", "Items to bill stuck in hierarchy while the main is already billed - release them to Pending.", "wrongstuckhierarchy", "data-wsh-sub", "primary", "Wrong Stuck in Hierarchy ITB › Billed Primary"),
          ] },
        { id: "measuring-points", name: "Measuring Points", icon: "plug",
          desc: "Re-activate an inactive measuring point and release its calculated readings.",
          legacy: ["MP Tools"], keywords: "mp activate tmp",
          views: [v("activate", "Re-activate MP", "", "mptools", "data-mpt-sub", "tmpact", "TMP Activate MP")] },
        // RJ 2026-12-21: Readings Hub tab "Monthly readers" - what each reader sent from the Route App per billing period
        { id: "monthly-readers", name: "Monthly IBOS Reading", icon: "user",
          desc: "Per billing period, each reader and the meters he read - no-read code, estimated or not, itinerary - and search a NISS or meter.",
          legacy: ["Readings Hub › Monthly IBOS Reading", "Monthly readers"], keywords: "ibos reader route app itinerary no read code estimated ext_route_ref unload",
          views: [v("monthly", "Monthly IBOS Reading", "", "readingshub", "data-rdisc-sub", "monthly", "Readings Hub › Monthly IBOS Reading")] },
        { id: "readings-hub", name: "Readings Hub", icon: "book", hidden: true,
          desc: "Classic launcher for reading work - in v2 this section page replaces it.",
          legacy: ["Readings Hub"], views: [v("main", "Readings Hub", "", "readingshub", "data-rdisc-sub", "hub", "Readings Hub › Hub")] },
      ],
    },
    {
      id: "issuance", name: "Bill Issuance", short: "Issuance", color: "#f59e0b", icon: "s_issuance",
      desc: "Why a bill did not come out: services with no bill, blocked issuance, duplicate items to bill and the wrong billing period.",
      tools: [
        { id: "pending-bills", name: "Pending Bills", icon: "hourglass",
          desc: "Water and Electricity services with no bill, per billing period, and why - reading, item to bill, hierarchy or anomaly.",
          legacy: ["Pending Bills"], keywords: "missing bill notice period hierarchy",
          views: [v("main", "Pending Bills", "", "pendingbills")] },
        { id: "issuance-checks", name: "Issuance Checks", icon: "receipt",
          desc: "Accounts whose bills did not come out as expected - rate-only months, terminated accounts, temp stops.",
          legacy: ["Bill Issuance Validator"], keywords: "case 1 1.5 2 3 4 5 temp stop rate waiting other services previous period",
          views: [
            v("case1", "Rate Bill Only", "Previous month has only the rate bill: stuck bill + new contract match.", "billissuance", "data-biss-sub", "case1", "Case 1 - Prev Month Rate Only"),
            v("case15", "Previous Period Held", "Previous period held (waiting / invoicing) while the other service is waiting or generated up to 3 periods later.", "billissuance", "data-biss-sub", "case15", "Case 1.5 - Prev Period Held"),   // RJ 2026-12-28
            v("case2", "Terminated, Period Mismatch", "Terminated accounts needing a billing-period fix.", "billissuance", "data-biss-sub", "case2", "Case 2 - Terminated Account Period Mismatch"),
            v("case3", "All Contracts, Bills Complete", "Accounts flagged on every contract status while their bills are complete.", "billissuance", "data-biss-sub", "case3", "Case 3 - All Contract Status - Bills Complete"),
            v("case5", "Temp Stop", "Accounts held by a temp stop (5002 PCAL, 5003 / 5004) on an invoicing bill.", "billissuance", "data-biss-sub", "case5", "Case 5 - Temp Stop"),
            v("case4", "Unclassified", "Accounts that fit none of the other checks.", "billissuance", "data-biss-sub", "case4", "Case 4 - Unclassified"),
          ] },
        { id: "duplicate-itb", name: "Duplicate Items to Bill", icon: "copy",
          desc: "Water / Electricity supplies with two items to bill in the same period - spot the duplicate and cancel it safely.",
          legacy: ["DOUBLE ITB", "Double ITBs"], keywords: "double itb duplicate",
          views: [v("main", "Water & Electricity", "", "doubleitb", "data-ditb-sub", "main", "Water & Electricity")] },
        { id: "billing-period", name: "Wrong Billing Period", icon: "calclock",
          desc: "Readings and items to bill sitting in the wrong billing period, and the service requests raised for it.",
          legacy: ["Incorrect Billing Period", "Service Requests › SR Incorrect Billing Period"], keywords: "incorrect period sr quick fix",
          views: [
            v("detect", "Readings & Items", "Readings and items billed in the wrong billing period.", "incorrectbillingperiod", "", "", "Incorrect Billing Period"),
            v("sr", "SR Quick Fix", "Unresolved SRs with an incorrect billing period anomaly and a reading lower than the previous one.", "srquickfix", "data-srq-sub", "incbp", "Service Requests › SR Incorrect Billing Period"),
          ] },
      ],
    },
    {
      id: "accuracy", name: "Bill Accuracy", short: "Accuracy", color: "#ef4444", icon: "s_accuracy",
      desc: "Bills that came out but look wrong, and the rebillings that correct them - follow them until they are billed again.",
      tools: [
        { id: "suspicious-bills", name: "Suspicious Bills", icon: "alert",
          desc: "Issued bills that break a billing rule - critical, rebill as soon as possible.",
          legacy: ["Wrong Bill", "Wrong Bills"], keywords: "case 2 case 4 distribution regularized",
          views: [
            v("case2", "% Distribution, Metered Secondary", "% distribution mains with a metered secondary.", "wrongbill", "data-wb-sub", "case2", "Case 2 - % Distribution with metered secondary"),
            v("case4", "First Bill Regularized", "First bill of a contracted service carrying a regularization concept (current period).", "wrongbill", "data-wb-sub", "case4", "Case 4 - First bill regularized"),
          ] },
        { id: "consumption-mismatch", name: "Consumption Mismatch", icon: "scale",
          desc: "Bills whose billed consumption does not match what the readings say.",
          legacy: ["Wrong Billed Consumption"], keywords: "consumption billed",
          views: [v("main", "Consumption Mismatch", "", "wrongbilledconsumption")] },
        { id: "rebilling", name: "Rebilling Tracker", icon: "repeat",
          desc: "Open rebillings, the ones ScriptGen tagged, and finished ones still blocked - follow each until it is billed.",
          legacy: ["Rebilling Monitor"], keywords: "rebill massive lacks data offline",
          views: [
            v("open", "Open", "Open rebilling activities - pending / in process.", "rebillingmonitor", "data-rbm-sub", "open", "Open rebillings"),
            v("tagged", "Tagged by ScriptGen", "Rebillings ScriptGen started or tagged.", "rebillingmonitor", "data-rbm-sub", "tagged", "ScriptGen-tagged"),
            v("offline", "Offline Task Error", "Rebilled, but the End Massive Rebilling action is still pending.", "rebillingmonitor", "data-rbm-sub", "offlineerr", "Rebilling complete with offline task error"),
            v("lacksdata", "Missing Bill Date", "Disputed bills on an anomalous (Lacks Data) or still disputed rebilling line.", "rebillingmonitor", "data-rbm-sub", "lacksdata", "Anomaly in bill date (LACKS DATA)"),
          ] },
      ],
    },
    {
      id: "sanitary", name: "Sanitary", short: "Sanitary", color: "#06b6d4", icon: "s_sanitary",
      desc: "Everything about the sanitary service in one place - charges, subsidy, status against water and what blocks its bill.",
      tools: [
        { id: "sanitary-charges", name: "Sanitary Charges", icon: "dropoff",
          desc: "Sanitary amounts that should not be there, or are missing - most are critical.",
          legacy: ["Sanitary"], keywords: "high zero disconnected terminated w-san01",
          views: [
            v("high", "Unusually High", "Sanitary bill above 14,158 and higher than the water bill - rebill ASAP.", "sanitarystatus", "data-sst-sub", "highsan", "Unusual high Sanitary"),
            v("zero", "Zero With Water Use", "Charging-tariff sanitary bill = 0 while water was consumed (current period).", "sanitarystatus", "data-sst-sub", "san0", "Sanitary 0 with water consumption"),
            v("disc", "Charged While Disconnected", "Premise disconnected from the sanitary network, still on W-SAN01 charges.", "sanitarystatus", "data-sst-sub", "disccharged", "Disconnected, still charged"),
            v("waterterm", "On, Water Terminated", "Sanitary active / pending termination while the water is terminated.", "sanitarystatus", "data-sst-sub", "waterterm", "Sanitary on, water terminated"),
          ] },
        { id: "sanitary-subsidy", name: "Subsidy Mismatch", icon: "percent",
          desc: "Water and sanitary tariffs that disagree on the subsidy (W-D2 vs W-SAN02 / W-SAN03).",
          legacy: ["Sanitary › Subsidized water…", "Sanitary › Water not subsidized…"], keywords: "w-d2 w-san02 w-san03 tariff",
          views: [
            v("water", "Only Water Subsidized", "Water tariff W-D2 while its sanitary tariff is not W-SAN02 / W-SAN03.", "sanitarystatus", "data-sst-sub", "subsidy", "Subsidized water, sanitary not subsidized"),
            v("sanitary", "Only Sanitary Subsidized", "Sanitary tariff W-SAN02 / W-SAN03 while its water tariff is not W-D2.", "sanitarystatus", "data-sst-sub", "subsidyrev", "Water not subsidized, sanitary subsidized"),
          ] },
        { id: "sanitary-vs-water", name: "Sanitary vs Water", icon: "compare",
          desc: "Sanitary status and dates that do not follow the water service on the same account.",
          legacy: ["Temp Dashboard › sanitary tabs"], keywords: "status last bill date",
          views: [
            v("status", "Status Not Matching", "Sanitary status that does not match the water status.", "tempdashboard", "data-tmpd-sub", "sanitary", "SANITARY not Match Water Status"),
            v("side", "Side by Side", "Water and sanitary status next to each other.", "tempdashboard", "data-tmpd-sub", "wsstatus", "Water vs Sanitary status"),
            v("lbd", "Last Bill Date Ahead", "Sanitary last bill date later than the billing date.", "tempdashboard", "data-tmpd-sub", "sanlbd", "Sanitary: last bill date > billing date"),
          ] },
        { id: "sanitary-blocks", name: "Sanitary Billing Blocks", icon: "block",
          desc: "What keeps a sanitary bill from coming out: stuck item to bill, a duplicate, or an SR waiting on water.",
          legacy: ["Wrong Stuck in Hierarchy ITB › Sanitary", "DOUBLE ITB › Sanitary only", "Service Requests › Sanitary Anomaly"], keywords: "stuck duplicate h2o pending sr",
          views: [
            v("stuck", "Stuck, Water Billed", "Sanitary item to bill stuck while the water is billed / pending.", "wrongstuckhierarchy", "data-wsh-sub", "sanitary", "Wrong Stuck in Hierarchy ITB › Sanitary Stuck, Water Billed/Pending"),
            v("dup", "Duplicate Item to Bill", "Sanitary supplies with two items to bill in the same period.", "doubleitb", "data-ditb-sub", "sanonly", "DOUBLE ITB › Double ITB - Sanitary only"),
            v("sr", "SR: Water Pending", "Sanitary anomaly SRs waiting for the water (H2O) to be billed.", "srquickfix", "data-srq-sub", "sanh2o", "Service Requests › Sanitary Anomaly - H2O Pending"),
          ] },
      ],
    },
    {
      id: "accounts", name: "Accounts & Debt", short: "Accounts", color: "#8b5cf6", icon: "s_accounts",
      desc: "Account-level work: debt transfers (TNB), disconnections for non-payment, campaigns, customer checks and open service requests.",
      tools: [
        { id: "tnb", name: "TNB Cases", icon: "bolt",
          desc: "Every TNB case: debt not transferred or sent to the wrong account, cancelled contracts, disconnections, double sanitary.",
          legacy: ["TNB Dashboard"], keywords: "tnb rccs debt transfer case",
          views: [
            v("summary", "Summary", "Headline numbers and what to act on first.", "tnbdashboard", "data-tnbd-sub", "summary", "Summary"),
            v("notransfer", "Debt Not Transferred", "Solved TNB RCCS whose source bill never reached the destination account.", "tnbdashboard", "data-tnbd-sub", "nottransferred", "Case 1 · Debt not transferred"),
            v("wrongdest", "Wrong Destination", "Debt transferred, but not to the RCCS's chosen account.", "tnbdashboard", "data-tnbd-sub", "wrongdest", "Case 2 · Transferred to wrong account"),
            v("cancelled", "Cancelled Contract", "TNB RCCS whose account has only cancelled contracts for that service.", "tnbdashboard", "data-tnbd-sub", "cancelled", "Case 3 · Cancelled contract"),
            v("cycledisc", "Cycle vs Disconnection", "Cycle and disconnection reading on the same date, at least one TNB.", "tnbdashboard", "data-tnbd-sub", "cycledisc", "Case 4 · Cycle vs Disconnection"),
            v("disc", "Disconnections", "Disconnection readings in TNB with ready usage.", "tnbdashboard", "data-tnbd-sub", "disctnb", "Case 5 · TNB disconnections"),
            v("continues", "Still Getting Readings", "Open TNB RCCS whose supply kept getting TNB readings afterwards.", "tnbdashboard", "data-tnbd-sub", "continues", "Case 6 · Continues TNB"),
            v("santwice", "Sanitary Billed Twice", "Two live TNB sanitary bills on the same date, not credited yet.", "tnbdashboard", "data-tnbd-sub", "sanitarytwice", "Case 7 · Sanitary billed twice"),
            v("onlycancelled", "Only Cancelled Contracts", "Accounts whose contracts of a service are all cancelled.", "tnbdashboard", "data-tnbd-sub", "onlycancelled", "Case 8 · Only cancelled contracts"),
          ] },
        { id: "dunning", name: "Non-Payment Disconnections", icon: "power",
          desc: "Disconnection and termination work orders for non-payment: last 7 days, open vs resolved, debt, details and the reading of each work order.",
          legacy: ["Dunning"], keywords: "dunning csd work order termination reading out of cycle",
          views: [   // RJ 2026-12-21 "make sure all v2 and v3 are also updated" - Termination tab added 2026-12-20
            v("disconnection", "Disconnections", "Disconnection work orders for non-payment (CSD).", "dunning", "data-dun-sub", "disconnection", "Disconnection"),
            v("termination", "Terminations", "Termination due to non-payment work orders, with the Out Of Cycle -> Disconnection reading script.", "dunning", "data-dun-sub", "termination", "Termination due to non-payment"),
          ] },
        { id: "campaign", name: "Billing Campaign 2026", icon: "card",
          desc: "Fix Billing Campaign 2026 requests: who qualifies, bank / no bank, subsidized billing and cancellations.",
          legacy: ["FIX BILLING CAMPAIGN 2026"], keywords: "fix campaign wallet bahraini",
          views: [
            v("requests", "Requests", "Campaign requests and who qualifies.", "fixbillingcampaign", "data-fbc-sub", "campaign", "Campaign requests"),
            v("bfa", "Bahraini First Account", "Bahraini First Account categories.", "fixbillingcampaign", "data-fbc-sub", "bfacat", "Bahraini First Account categories"),
            v("planned", "Subsidized - Planned", "Subsidized accounts with planned billing.", "fixbillingcampaign", "data-fbc-sub", "planned", "Subsidized - planned billing"),
            v("nobill", "Subsidized - No Bill Yet", "Subsidized accounts whose bill was not generated.", "fixbillingcampaign", "data-fbc-sub", "subsidy", "Subsidized, bill not generated"),
            v("cancel", "Cancellations", "Cancelled campaign requests.", "fixbillingcampaign", "data-fbc-sub", "cancel", "Cancellation"),
            v("walletrelease", "Wallet Credit Release", "Every subsidy wallet and the credit released in the month.", "fixbillingcampaign", "data-fbc-sub", "walletrelease", "Monthly Credit Wallet release"),   // RJ 2026-12-30
          ] },
        { id: "account-checks", name: "Customer Checks", icon: "user",
          desc: "Customer-level checks: direct-debit eligibility against complaints and the RCCS list.",
          legacy: ["Temp Dashboard › DDI / RCCS tabs"], keywords: "ddi rccs direct debit complaints",
          views: [
            v("ddi", "DDI Eligibility", "Direct-debit eligibility against complaints.", "tempdashboard", "data-tmpd-sub", "ddi", "DDI eligibility × complaints"),
            v("rccs", "RCCS List Check", "Check a list of RCCS.", "tempdashboard", "data-tmpd-sub", "rccslist", "RCCS list check"),
            v("duprccs", "Duplicate RCCS", "RCCS raised more than once.", "tempdashboard", "data-tmpd-sub", "duprccs", "Duplicate RCCS"),
          ] },
        { id: "service-requests", name: "Open Service Requests", icon: "ticket",
          desc: "Open SRs by type and status, oldest first, with their JIRA comment.",
          legacy: ["Service Requests › Pending SRs (JIRA)", "Pending Service Requests"], keywords: "sr jira pending",
          views: [v("main", "Open SRs", "", "srquickfix", "data-srq-sub", "pending", "Pending SRs (JIRA)")] },
      ],
    },
    {
      id: "insights", name: "Insights", short: "Insights", color: "#0ea5e9", icon: "s_insights",
      desc: "Read-only statistics and trends - how billing and the open anomalies are moving.",
      tools: [
        { id: "billing-stats", name: "Billing Statistics", icon: "bars",
          desc: "Bills issued per period, type and status, with fixed-billing and signal breakdowns.",
          legacy: ["Billing Statistics"], keywords: "stats accounts operations",
          views: [
            v("accounts", "Accounts by Status", "", "billingstats", "data-bst-sub", "accounts", "Accounts by status"),
            v("ops", "Operations", "", "billingstats", "data-bst-sub", "ops", "Operations"),
          ] },
        { id: "anomaly-stats", name: "Anomaly Statistics", icon: "pulse",
          desc: "Open billing and reading anomalies by type, status and age.",
          legacy: ["Anomalies Statistics"], keywords: "anomaly stats known technical sanwatusg waternotbi sanitary h2o water not billed notbilled errtariff tariff",
          views: [   // RJ 2026-12-21 tabs + Known technical anomalies (SANWATUSG, WATERNOTBI)
            v("billing", "Billing Anomalies", "Pending billing anomalies (ESTAN00001 / 00009), by type and age.", "anomalystats", "data-as-kind", "billing", "Billing anomalies"),
            v("reading", "Reading Anomalies", "Pending reading anomalies (1000ANMSTA), by type and level.", "anomalystats", "data-as-kind", "reading", "Reading anomalies"),
            v("known", "Known Anomalies", "Known technical anomalies: Water vs Sanitary consumption (SANWATUSG), SANITARY - H2O notbilled: fix with script / work needed first (WATERNOTBI), Incorrect tariff (ERRTARIFF).", "anomalystats", "data-as-kind", "known", "Known technical anomalies"),
          ] },
      ],
    },
    {
      id: "workbench", name: "Workbench", short: "Workbench", color: "#6366f1", icon: "s_workbench",
      desc: "Look anything up and write your own SQL: bulk lookups, the SQL workspace, the scripts it builds and AI help.",
      tools: [
        { id: "bulk-lookup", name: "Bulk Lookup", icon: "check",
          desc: "Paste many accounts or NISS and see contracts, bills, readings and meters in one table.",
          legacy: ["Bulk Checker"], keywords: "bulk checker paste",
          views: [v("main", "Bulk Lookup", "", "bulkchecker")] },
        { id: "account-board", name: "Account & Reading Board", icon: "table",
          desc: "Working board of accounts with their readings.",
          legacy: ["Temp Dashboard › Accounts & readings"], keywords: "temp dashboard",
          views: [v("main", "Accounts & Readings", "", "tempdashboard", "data-tmpd-sub", "accounts", "Accounts & readings")] },
        { id: "sql-workspace", name: "SQL Workspace", icon: "sql",
          desc: "Run your own SQL, edit cells in the result and turn the changes into an update script.",
          legacy: ["Workspace"], keywords: "query edit",
          views: [v("main", "SQL Workspace", "", "workspace")] },
        { id: "script-review", name: "Script Review", icon: "script",
          desc: "Review, copy or download the update script built from your Workspace edits.",
          legacy: ["Script"], views: [v("main", "Script Review", "", "script")] },
        { id: "script-history", name: "Script History", icon: "history",
          desc: "Every script ScriptGen generated - who, when, what for - with its rollback.",
          legacy: ["History"], keywords: "rollback released",
          views: [v("main", "Script History", "", "history")] },
        { id: "ai", name: "AI SQL Assistant", icon: "sparkle",
          desc: "Ask the AI to write, explain or speed up a SQL query.",
          legacy: ["AI Assist"], views: [v("main", "AI SQL Assistant", "", "ai")] },
      ],
    },
    {
      id: "admin", name: "Knowledge & Admin", short: "Admin", color: "#64748b", icon: "s_admin",
      desc: "How OUC works, the user guide, integrations and the settings of ScriptGen itself.",
      tools: [
        { id: "ouc-knowledge", name: "OUC Knowledge Base", icon: "brain",
          desc: "How OUC / EWA works: statuses, anomaly rules, batches, error codes and terms - searchable.",
          legacy: ["All About OUC"], keywords: "ouc ewa knowledge glossary",
          views: [v("main", "OUC Knowledge Base", "", "oucknowledge")] },
        { id: "ouc-atlas", name: "OUC Atlas", icon: "map",
          desc: "What we learned about OUC as animated workflow diagrams - from customer to bill to payment.",
          legacy: ["OUC Atlas"], keywords: "atlas workflow diagram animated",
          views: [v("main", "OUC Atlas", "", "oucatlas")] },
        { id: "docs", name: "Documentation", icon: "docs",
          desc: "User guide, technical notes and the query library behind every page.",
          legacy: ["Documentation"], keywords: "guide help",
          views: [
            v("guide", "User Guide", "", "documentation", "data-docs-sub", "guide", "User guide"),
            v("tech", "Technical Notes", "", "documentation", "data-docs-sub", "tech", "Technical specifications"),
            v("queries", "Query Library", "", "documentation", "data-docs-sub", "queries", "Query library"),
          ] },
        { id: "efts", name: "EFTS Reprocess", icon: "send",
          desc: "Re-send EFTS input messages to the EFTS service through the SSH tunnel and see each result.",
          legacy: ["Reprocess EFTS"], keywords: "efts ssh",
          views: [v("main", "EFTS Reprocess", "", "reprocessefts")] },
        { id: "usage", name: "Usage Dashboard", icon: "usage",
          desc: "How ScriptGen is used: scripts generated, tables touched and activity over time.",
          legacy: ["Dashboard"], views: [v("main", "Usage Dashboard", "", "dashboard")] },
        { id: "utilities", name: "Utilities", icon: "sliders",
          desc: "Handy utilities and housekeeping helpers.",
          legacy: ["Tools"], views: [v("main", "Utilities", "", "tools")] },
        { id: "settings", name: "Settings", icon: "settings",
          desc: "Database connection, SSH tunnel, AI, e-mail alerts, users and menu access.",
          legacy: ["Settings"], views: [v("main", "Settings", "", "settings")] },
      ],
    },
  ];

  // Overview = classic home page with every live counter (kept as the v2 "Live Overview").
  const OVERVIEW_TOOL = { id: "overview", name: "Live Overview", icon: "overview",
    desc: "Every live counter of the classic Overview, the critical alerts and the daily digest.",
    legacy: ["Overview"], views: [v("main", "Live Overview", "", "overview")] };

  window.SG_V2 = { ICONS, SECTIONS, OVERVIEW_TOOL };
})();
