/* =====================================================================
   ScriptGen - OUC Atlas, plain-language layer (RJ 2026-12-11: "information is so bad, like copy pasted").
   The first three data files hold the facts (tables, codes, classes). This file holds what a person needs to READ:
   what happens, why it matters, where to look in ScriptGen. The engine shows this first and tucks the technical detail
   under "Under the hood". Content is still CODE-DERIVED from docs/ouc_knowledge/*.md, not DB-verified; where the notes
   do not say, the text says "usually" or "the code suggests".
   Shape: A.plain = { readFirst[], stages{id}, flows{id:{intro,steps[]}}, trouble[] }. Flow steps line up by position with
   the steps in sg-ouc-atlas-data2.js / -data3.js (t = short title, short = one line for the list, say = what happens,
   why = why it matters, look = where to see it in ScriptGen).
   ===================================================================== */
(function () {
  const A = (window.OUC_ATLAS = window.OUC_ATLAS || {});
  const P = (A.plain = A.plain || {});

  P.readFirst = [
    { n: "1", h: "The customer pays through an account", p: "A customer can have several accounts. Everything that is billed, collected or cut hangs on the account, not on the person. When someone asks why a customer was billed or cut, start from the account." },
    { n: "2", h: "Services sit on a supply, not on a meter", p: "The physical side (supply, measuring point, meter) exists before anyone moves in. A service reaches its meter only through the sector supply, the NISS. Move-in attaches the customer to what is already there." },
    { n: "3", h: "A reading becomes a bill in four hops", p: "Reading, then usage, then an item to bill, then a bill. Each hop has its own status and its own batch. A reading or item that stops on the way is the usual reason for a missing bill." },
    { n: "4", h: "Billed is not issued", p: "A bill is first conformed (calculated). Issuing is a separate step that writes the notice the customer receives. Many 'why was it not sent' cases stop between the two." },
    { n: "5", h: "Unpaid notices walk a ladder", p: "An overdue notice puts the account in an unpaid group. The group moves along reminder, door tag, cut and agency steps. How many days it waits at each step is a setting, not code." },
  ];

  // ---- the 10 stages of the journey ----
  P.stages = {
    account: { story: "A customer pays through an account. The account is created switched off and is switched on at move-in. How the account is paid (bank, card, or over the counter) is a property of the account.", forYou: "Every billing and collection question ends on an account. It is the first thing to look up.", look: "Search PFOSTS or MOCOB in All About OUC for the status and collection codes." },
    supply: { story: "The physical side exists before any customer arrives: a supply at an address, one sector supply for each service (electricity, water, sanitary...), a measuring point where the meter is read, and the meter itself. The customer is attached later.", forYou: "A contracted service is linked to a meter only through its sector supply. There is no direct line from a service to one measuring point.", look: "Entity map, click Sector supply." },
    movein: { story: "A move-in request creates the contract and the contracted service, and picks the tariff. Nothing is live yet. A field order has to be completed first; that switches the service and the account on.", forYou: "A service that stays 'pending' almost always means its field order was never resolved. A wrong tariff on a bill usually started at this step.", look: "Service Requests menu." },
    reading: { story: "Every billing period the routes create a reading for each measuring point. The meter reader's handheld, the Route App or the smart-meter system fills in the value. The system checks the value before it trusts it.", forYou: "'Pending validation' readings are usually in a route nobody has closed yet.", look: "Reading Validation and Readings Hub." },
    usage: { story: "Usage is this reading minus the last. A calculation turns it into billable usage, or parks the reading as an anomaly: too high, too low, lower than before, a bad date. Parked readings are not billed until someone resolves them or a retry batch releases them.", forYou: "A reading stuck as anomalous has an open anomaly row. Find the anomaly, not the reading, to learn why.", look: "Reading Validation, Date Anomaly, Wrong Stuck Hierarchy." },
    itb: { story: "Billing does not read readings directly. It reads items to bill: one per billing service per period, carrying the usage. An item can wait for a curve, for another bill, or for the main meter of a hierarchy.", forYou: "An item waiting at the hierarchy status means a child meter is waiting for its main meter. Look at the main meter first.", look: "Double ITB and Pending Bills." },
    bill: { story: "The billing run turns each pending item into a bill. It finds the tariff, prices every concept (fixed charge, usage tiers, tax, subsidy) and leaves the bill conformed: calculated, but not yet sent to the customer.", forYou: "Credit notes and refunds are not a separate thing: they are bills of another type.", look: "Pending Bills shows services with no bill for a period, and why." },
    issuance: { story: "Issuing is a second step. Statement generation collects a customer's conformed bills, writes a temporary notice, then creates the real notice with the bill and notice numbers.", forYou: "Most 'why was it not issued' cases stop here: an incomplete account, a lock, a move-out close by, or an address the system cannot place.", look: "Bill Issuance. It re-scans the five known cases." },
    payment: { story: "When money arrives (bank file, card, cashier) it is split across the customer's open notices and bills. Pending amounts drop, bills become collected, and anything extra becomes credit.", forYou: "The payment-to-bill table is the audit trail. If a payment moved, that table says where it went.", look: "Search ONLINE_COLLECTION in All About OUC." },
    debt: { story: "A notice not paid by its due date becomes overdue, and the account enters a collection process: reminders, a door tag, a cut order, an agency. The days between steps are settings.", forYou: "To know why an account was or was not cut, look at its unpaid group, its next step date, and its exemption locks.", look: "Dunning menu." },
  };

  // ---- flows: plain text per step, same order as the data files ----
  P.flows = {
    movein: { intro: "A new customer moves into an address that already has a supply and a meter. Follow how an inactive, empty set of records becomes an account that can be billed.", steps: [
      { t: "A move-in request is opened", short: "The request is logged", say: "Customer service opens a move-in request for an address. It records who is moving in and which services they want." },
      { t: "An account is ready, switched off", short: "Created inactive", say: "A default account for the customer is created first, in the inactive state. Nothing can be billed on it yet." },
      { t: "The contract is found or created", short: "One contract per customer and address", say: "The system looks for the contract of this customer at this address and creates one if there is none. The customer also becomes a contract holder." },
      { t: "Each service is created, pending", short: "Water, electricity... each one", say: "One contracted service is created per requested service, tied to the supply point and marked pending. It also records how it will be switched on: by a field order, or on a date when there is no visit." },
      { t: "The tariff is attached", short: "Fare and billing frequency", say: "A billing service is created that holds the tariff and how often the customer is billed. The tariff was chosen during the request. It is not worked out later.", why: "A wrong tariff on a bill usually started here." },
      { t: "Charges and documents", short: "Deposit and fees", say: "Deposits and connection fees are raised and the request document is updated." },
      { t: "The field order is completed", short: "The moment billing can start", say: "When the technician's order is resolved the service becomes active, the first billing date is set, and the account is switched on.", why: "A service stuck as pending usually means this order was never resolved.", look: "Service Requests menu." },
      { t: "The supply point goes active", short: "Sector supply: pending to active", say: "A step on the same order moves the sector supply from pending contract to active. The request normally ends solved.", why: "Linking the meter is a separate job done from device maintenance. It is not part of the move-in." },
    ] },
    reading2bill: { intro: "The road of one reading from the route to a conformed bill. Each hop has its own status, so a reading that stops tells you where to look.", steps: [
      { t: "Readings are generated", short: "An empty reading per meter", say: "Before each cycle the system creates an empty reading for every measuring point on a route, tagged with the billing period." },
      { t: "A value comes in", short: "Handheld, Route App or smart meter", say: "The reader's handheld, the Route App or the smart-meter system supplies the value. When every reading of the supply has a value, it goes on to validation." },
      { t: "The route is confirmed", short: "Closing the route releases its readings", say: "Closing a route releases its readings for calculation. Readings in a route that is still open stay in pending validation.", why: "Most pending-validation readings are in a route nobody has finalized.", look: "Reading Validation." },
      { t: "Is the value believable?", short: "Validators check it", say: "The checks look for high or low usage, a reading below the previous one, a bad date, a period too long or too short, the same value repeated, too many digits, and usage on a locked or inactive meter. A failure parks the reading as an anomaly.", why: "Nothing parked goes to billing until the anomaly is resolved or retried." },
      { t: "Usage is calculated", short: "This reading minus the last", say: "Usage is this reading minus the previous one. A missing value can be estimated here. The reading is then marked usage calculated." },
      { t: "Sent to billing", short: "An item to bill is created", say: "A usage record is built and an item to bill is created for the billing service and period. The reading is marked sent to bill. Children of a hierarchy, curves and other bills can make the item wait.", look: "Double ITB." },
      { t: "The bill is created", short: "Conformed, not yet issued", say: "The billing batch turns the pending item into a bill, marks the item billed and the readings billed. The bill is left conformed." },
      { t: "Issuance takes over", short: "See the issuance flow", say: "The customer has not been sent anything yet. The bill still has to be issued; that is the next flow." },
    ] },
    issuance: { intro: "From a conformed bill to the notice the customer receives. The table at the bottom lists the six reasons a bill stays behind.", steps: [
      { t: "A conformed bill waits", short: "Billed, not sent", say: "Billing is done, but the customer has not been sent anything yet." },
      { t: "Accounts are picked", short: "First issuance batch", say: "The first issuance batch selects accounts that have conformed bills and checks each one." },
      { t: "Is the account complete?", short: "Group billing and move-outs", say: "If a customer has several services and one has no bill or item yet, the bills wait so they can go out together. A move-out close by makes them wait for the final bill.", why: "These two waiting states return on a later run by themselves.", look: "Bill Issuance." },
      { t: "A draft notice is written", short: "One draft row per bill", say: "A draft row is written for each bill and the bill moves to in invoicing.", why: "Retrying a failed issuance means putting the draft row back to pending." },
      { t: "Statement creation starts", short: "Lock check first", say: "The second batch takes accounts with pending drafts, up to a per-run limit, and first checks the account's locks. An invoice or emission lock stops it with error 9117." },
      { t: "The real notice is created", short: "Notice linked to each bill", say: "The notice and its link to each bill are created, and the bill becomes invoiced." },
      { t: "Statement document and numbers", short: "Numbers are issued last", say: "The statement document is produced. The bill number and the notice number are generated last." },
      { t: "Old drafts are cleaned", short: "Cleanup batch", say: "A cleanup batch deletes finished drafts.", why: "A bill can sit in invoicing with no draft row after a cleanup. To retry it, the draft has to be recreated." },
    ] },
    payment: { intro: "What changes when money arrives. The balance falls in three places, and one table keeps the trail.", steps: [
      { t: "Money arrives", short: "Bank file, card or cashier", say: "Payments come in a lot: a bank or EFT file, a card batch or the cashier. Each payment in the lot becomes a payment row." },
      { t: "A rule decides where it goes", short: "Allocation rule", say: "An allocation rule decides which notices and bills get the money first, for example the oldest due date first, or by pending amount." },
      { t: "The payment is tied to bills", short: "The audit trail", say: "One row per notice and bill pair records how much of the payment went there. This table is the proof of where the money went.", look: "Search ONLINE_COLLECTION in All About OUC." },
      { t: "The notice-bill balance drops", short: "First of three balances", say: "The pending amount of the notice-bill pair goes down by the allocated amount." },
      { t: "The notice balance drops", short: "Settled or partly collected", say: "The notice becomes settled at zero, or partially collected." },
      { t: "The bill balance drops", short: "Collected at zero", say: "At zero the bill becomes collected, rounded to the currency. A history row records the change." },
      { t: "Extra becomes credit", short: "Overpayments and moves", say: "Overpayments, deallocations, reallocations and transfers create a credit on the account. A daily batch applies credits to open bills.", why: "A customer who paid but still shows a balance may have credit that is waiting, or locked from manual allocation." },
      { t: "Accounting is fed", short: "Aggregated for the ledger", say: "The collections feed the accounting aggregation." },
    ] },
    rebill: { intro: "How a wrong bill is replaced, and what happens to its notice and to the payments already made on it.", steps: [
      { t: "A claim opens an activity", short: "The original is marked claimed", say: "A claim opens a rebilling activity and the original bill is marked claimed." },
      { t: "The activity is treated", short: "Cancel and create", say: "The disputed bill is cancelled and the replacement is created." },
      { t: "The notice is zeroed", short: "Amounts go to zero", say: "The cancelled bill's amounts on the notice go to zero and the notice total and pending amount drop. With no other bill on it, the notice is cancelled. A draft notice goes to cancelled." },
      { t: "Payments are moved", short: "To the new bill, or to credit", say: "Payments made on the old bill are reallocated with the reason Rebilling. The money goes to the new bill, or to credit when there is none." },
      { t: "The new bill is created", short: "A bill of rebilling type", say: "The replacement is a bill of rebilling type, conformed. A link table ties the original, the replacement and the credit note together.", why: "There is no 'replaced by' column. Use the link table." },
      { t: "The original is marked rebilled", short: "Final status", say: "The original is marked disputed and rebilled, and gets its final status when the activity closes." },
      { t: "Mass rebilling", short: "Bulk batch", say: "A batch treats many activities at once. An activity that fails is retried on the next run.", look: "Rebilling Monitor." },
    ] },
    dd: { intro: "How an account moves from paying over the counter to a bank debit, and back.", steps: [
      { t: "A case is opened", short: "Direct-debit set-up", say: "A direct-debit set-up case is opened. It is refused when a cancellation is pending, the customer is a legal case, or the account is already domiciled." },
      { t: "Bank data is staged", short: "Held in a staging table", say: "The bank details go to a temporary table first. They are not on the account yet." },
      { t: "The account number is validated", short: "Format and IBAN check", say: "Digits only, the agency format, the country rule and, for an IBAN, the modulo-97 check." },
      { t: "Sent to the bank", short: "Must be acknowledged", say: "The data goes to the bank through the direct-debit interface. The answer has to contain an acknowledgement, otherwise the step fails." },
      { t: "The account is switched to bank", short: "Not domiciled to bank", say: "The account gets the new bank link and the collection form, and the staging row is marked processed.", why: "Which workflow step runs this after the bank answers was not traced." },
      { t: "Debits are sent", short: "Monthly file to the bank", say: "The debit file becomes bank messages of the direct-debit type." },
      { t: "Cancellation", short: "Back to not domiciled", say: "The cancel is sent to the bank. A forced cancel runs when a new debit replaces the old one. The account returns to not domiciled." },
    ] },
    dunning: { intro: "From an overdue notice to a cut and a reconnection. Every wait between steps is a parameter in the database.", steps: [
      { t: "The notice becomes overdue", short: "After the grace days", say: "When the notice is older than the due date plus the grace days, a batch marks it overdue." },
      { t: "The unpaid group is created", short: "One group per account", say: "The unpaid bills of overdue notices are attached to the account's unpaid group, or a new group is started at the first step." },
      { t: "The next step gets a date", short: "Entry date plus the stay", say: "The trigger date is the date the group entered its state plus the minimum stay of that state, never earlier than the run date.", why: "If a group should have moved and did not, its trigger date is the first thing to read." },
      { t: "Exemptions are checked", short: "Locks that protect the account", say: "Groups due to move that should have an exemption lock and do not are listed for review." },
      { t: "The group moves", short: "State change and history", say: "Groups whose date is due change state. A history row is written and the activities of the new state run, if the state is active." },
      { t: "Reminder, tag or cut order", short: "What the new state does", say: "The new state sends a letter, leaves a door tag, or creates a cut work order. A cut validator and the cutoff exemption lock can stop an order." },
      { t: "The field order is resolved", short: "Cut performed", say: "When the technician resolves the order, the activity is marked performed." },
      { t: "Letters leave", short: "Export, then PDF", say: "Pending letters are exported to a file and the PDFs are produced." },
      { t: "Payment restarts the group", short: "Reconnection", say: "When the debt is paid the group restarts. Settings decide the reconnection work order, its charge, and whether reconnection is automatic.", look: "Dunning menu." },
    ] },
    meter: { intro: "Who links a meter to a measuring point. This happens from the device maintenance screen, not during move-in.", steps: [
      { t: "Device maintenance screen", short: "Install, remove, lock, unlock", say: "A technician or back-office user installs, removes, locks or unlocks a device from the device maintenance screen." },
      { t: "The measuring point is found or created", short: "One per position", say: "The point of that position is reused, or a new one is created." },
      { t: "The old link is closed", short: "If the meter was elsewhere", say: "If the device was on another point, that link gets a removal date and the point loses its meter." },
      { t: "The meter is linked to the point", short: "Link row with install date", say: "A link row with the installation date is created. The point gets its meter, its install date and its status. A device already linked and open raises an error.", why: "An open link row, one with no removal date, is the meter on the point now." },
      { t: "Position and device status", short: "History is kept", say: "The equipment position, the device position and the status history are written. The device becomes installed." },
      { t: "Removal", short: "Cleared or delivered", say: "On removal the raising date is set, the position cleared, and the device is marked removed or delivered to the customer." },
    ] },
    estimate: { intro: "When the system estimates instead of using a real reading, and how an estimate is marked. There is no 'estimated' status.", steps: [
      { t: "No value at read time", short: "No-read code group decides", say: "When the reader cannot read, the no-read code decides: estimate it, ask for a self-read, or treat it as zero consumption. Zero consumption copies the last value and is not an estimate." },
      { t: "Usage calculation asks for an estimate", short: "Flagged readings only", say: "The usage batch calls the estimator for readings flagged to be estimated." },
      { t: "Can this supply be estimated?", short: "Prepaid never can", say: "If the sector supply is not estimable the reading is held back as an anomaly. Prepaid supplies are never estimable." },
      { t: "Methods are tried in order", short: "Up to five, first answer wins", say: "Up to five methods are tried, chosen by meter type, rate type, supply type and billing class: last cycle, last year, three periods, a standard table, and so on. The first that returns a value wins." },
      { t: "Zero-estimate cases", short: "Locked period or dropped service", say: "A reading date in a locked period, or a service already dropped, gives zero." },
      { t: "The estimate is marked", short: "A flag on a normal row", say: "The reading is a normal usage-calculated row with the estimate flag and the method's id.", why: "To list estimated bills, filter on the flag, not on a status." },
      { t: "The flag reaches the bill", short: "Bill and lines show it", say: "The bill and its lines carry the estimated flag." },
    ] },
    prepaid: { intro: "What makes a service prepaid, how a recharge is billed, and what a switch changes.", steps: [
      { t: "Prepaid is a flag on the offered service", short: "Not on the account", say: "The prepaid flag is on the offered service. The prepaid rate types are the ones the code lists as prepaid." },
      { t: "A switch to prepaid is requested", short: "One main service, no payer bunch", say: "Allowed only with one live main service and no payer bunch, and not for company-expenses collection. The old service is moved out and a new prepaid one is created from the next day." },
      { t: "Amortization is set", short: "Paying old debt from recharges", say: "A rate and an amount for paying old debt from recharges, each at least the minimum setting." },
      { t: "A recharge is calculated", short: "Amount to usage", say: "The code works out how much usage the amount buys at the tariff. Part can go to existing debt." },
      { t: "The bill and the token", short: "Recharge bill, then the token", say: "A recharge bill is created, then the token for the meter." },
      { t: "Emergency and initial charges", short: "Special bill types", say: "An emergency recharge is blocked while earlier emergency bills are unpaid. The initial balance is its own bill type.", why: "The token table has no rows in the PRE snapshot, so prepaid may not be live. Ask the business." },
    ] },
    fare: { intro: "The fare is chosen at the request step. The rules only filter the list of fares the user can pick from.", steps: [
      { t: "Candidate fares are listed", short: "By supply and currency", say: "The list is built from the supply, the address and the currency. For prepaid and postpaid switches it is built from the sector supply and its service rate type." },
      { t: "The offered service limits the list", short: "Which fares it allows", say: "The offered service comes from the sector supply's service rate type, and it allows a fixed set of fares." },
      { t: "The billing class must fit", short: "Segment and fare pair", say: "The pair of segment and fare must exist, or the request fails." },
      { t: "Exceptional tariffs", short: "Reset when not in the list", say: "If the old fare is not in the list of the account's default exceptional tariff, the fare is reset and has to be chosen again." },
      { t: "The choice is stored", short: "On the billing service", say: "The fare goes onto the billing service. The account currency must equal the fare currency.", why: "To find the tariff of a service, read its billing service, not the contracted service." },
      { t: "Changes later", short: "History is kept", say: "Contract modify, change to metered and facilities modify can change the fare. A snapshot goes to the fare history first." },
    ] },
    price: { intro: "How one line of a bill gets its price. A fare is a tree, and the prices live in the calculation module, not on the fare.", steps: [
      { t: "Find the fare period", short: "Valid for the billing dates", say: "The fare has periods with dates. The one valid for the billing dates is used." },
      { t: "Take its concepts", short: "Charge types of the fare", say: "Every concept of that period is taken, such as fixed charge, usage, tax. Optional concepts are included only if the contract asks for them." },
      { t: "Load the calculation module", short: "The rule for each concept", say: "Each concept has a calculation module, a program that knows how to price it. It reads its parameters and its blocks (tiers)." },
      { t: "Calculate the line", short: "Fixed, tiers, time of use, subsidy", say: "A fixed charge, tiers by range and price, time of use or a subsidy. Each block applied writes a detail row, so a bill line can be explained.", why: "To explain a bill line, read its detail rows: they hold the price and the block." },
      { t: "Tax is added on top", short: "Linked to its base line", say: "Tax lines are calculated on the base lines and linked to them in the largest link table of the billing data." },
      { t: "Minimum and maximum", short: "Applied through special concepts", say: "The period's minimum and maximum are applied through the minimum and maximum concepts of the period." },
    ] },
    otc: { intro: "Fees, deposits, reconnection charges and quotations. A catalog of charge types with priced periods, billed off-cycle.", steps: [
      { t: "The charge type exists", short: "Catalog, period, module", say: "A catalog row per charge, then a priced period that points to a calculation module with parameters and blocks. It works like a fare." },
      { t: "A process asks for it", short: "Many callers", say: "Move-in, deposits, installments, debt transfer, budget plan, net-metering closure, reconnection, irregularities, work-request quotation, generator rental and sale orders all ask for charges." },
      { t: "Online: priced with tax", short: "One call", say: "The period and its module give the amount. Taxes are added by component and the lines are returned." },
      { t: "Bulk: a lot file is loaded", short: "Many charges at once", say: "A lot file fills the lot and its charges. The lot is loaded, pending, processed, anomalous or in batch." },
      { t: "The lot is processed", short: "Charge by charge", say: "The batch sets the lot to in batch, then prices and bills each charge. A billing lock on the contracted service stops that charge.", why: "A charge that fails goes anomalous. The rest of the lot continues." },
      { t: "An off-cycle bill is created", short: "Normal notice and collection", say: "The bill is of off-cycle type and joins the normal notice and collection chain." },
      { t: "The bill is tied to its cause", short: "Reference rows", say: "One row per bill and reference. A charge lot uses its own reference type." },
    ] },
    addservice: { intro: "A second service on an existing account, and what happens to secondary services when the main one goes.", steps: [
      { t: "An add-service request", short: "Only after compatible requests", say: "The request is allowed only after compatible earlier requests. The service goes under the existing contract and account." },
      { t: "A new contracted service", short: "Pending, with its billing service", say: "It is created pending, with its own billing service." },
      { t: "Primary and secondary are linked", short: "Followers point to the main one", say: "The primary service points to itself. A secondary one points to its primary. A new primary re-points existing secondary ones." },
      { t: "Activation", short: "Field order or a date", say: "Metered sectors are activated by field order. Non-utility and sanitary are activated by a scheduled date. Secondary services follow the primary." },
      { t: "Drop", short: "Pending to drop, then dropped", say: "A service goes pending to drop and then dropped. A landlord service goes to sleep. Dropping a main service drops its secondary ones." },
      { t: "Billing service and account", short: "Last service switches the account off", say: "The billing service is dropped. With no live service left, the account is switched off." },
    ] },
    hierarchy: { intro: "A main meter and child meters. The main meter's usage is shared with the children, so a child cannot be billed before its main meter is done.", steps: [
      { t: "The tree is on the measuring point", short: "Child points to main", say: "A child measuring point points to its main one. The type says which is which: principal, secondary, control, or principal coupled." },
      { t: "A child waits", short: "Its item is held back", say: "When the child's billing service is secondary, its item to bill is created in the waiting state, not pending." },
      { t: "The main meter is calculated", short: "Its usage is known first", say: "The usage batch calculates the main meter first." },
      { t: "Usage is distributed", short: "Linear, proportional, or none", say: "Linear or proportional distribution gives the children usage from the main, and what is left is the main's own. Or the main is billed whole, or nothing is shared.", why: "Which rule applies to which meter is not in the code that was read." },
      { t: "The child item is recreated", short: "Deleted and rebuilt", say: "The waiting item, its XML and its reading links are deleted and the child readings are updated, so the child is calculated with the main's data.", why: "It is deleted and rebuilt, not moved from waiting to pending." },
      { t: "Anomalies in the tree", short: "Children first, then the main", say: "One batch mode resolves child anomalies, then main anomalies, and only when no child anomaly is pending. A third mode handles non-hierarchy ones.", why: "A pending anomaly on any child keeps the whole chain waiting. Look there first for a stuck hierarchy.", look: "Wrong Stuck Hierarchy." },
      { t: "The bill is created", short: "Only pending items are billed", say: "The billing extractor takes only pending items, so a waiting child is never billed early." },
    ] },
  };

  // ---- troubleshooting: what you see -> what to check, in order ----
  P.trouble = [
    { sym: "A bill is calculated but the customer never received it", see: "The bill sits as conformed, or in invoicing, for days.", where: "Bill Issuance", q: "INCMSSGD10", causes: [
      ["The route was not read enough", "The issuance batch holds bills until enough of the route has been read. Look for the warning BI2018001."],
      ["The account is incomplete", "A service of the account has no bill or item yet, or it is group billing. The bills go to waiting for invoicing."],
      ["A move-out is close", "The bill waits for the final bill (waiting for final bill) when a move-out falls within the final-bill days."],
      ["The account has an invoice or emission lock", "Statement creation stops with error 9117. The draft rows stay pending."],
      ["The address cannot be placed", "No geographic entity on the bill address gives error 93, and the bill never reaches conformed."],
      ["The draft row is gone", "A bill in invoicing with no draft row was cleaned up. The draft has to be recreated before a retry."],
    ] },
    { sym: "A reading is stuck in pending validation", see: "The reading never moves on and no usage is calculated.", where: "Reading Validation, Readings Hub", q: "STSRED", causes: [
      ["The route is not finalized", "Pending validation is cleared when the route is confirmed. An open route holds all of its readings."],
      ["A value is missing on the supply", "Readings wait until every reading of the supply and period has a value."],
    ] },
    { sym: "A reading is stuck as anomalous", see: "The reading is parked and the service gets no bill.", where: "Reading Validation, Date Anomaly", q: "ANMCOD", causes: [
      ["There is an open anomaly row", "Read the anomaly, not the reading. The code says whether it is high or low usage, a lower reading, a bad date and so on."],
      ["Nobody has retried it", "A retry batch moves a parked reading back to available. A resolved anomaly is marked resolved."],
      ["It is in a hierarchy", "A child anomaly keeps the main meter waiting. Resolve the children first."],
    ] },
    { sym: "A service has a reading but no bill for the period", see: "The service shows up as missing in Pending Bills.", where: "Pending Bills", q: "pending bills", causes: [
      ["The item to bill is anomalous or waiting", "Check the item status: waiting for a curve, for another bill, or for a hierarchy."],
      ["There is no reading, or it is anomalous or not calculated", "Walk back along the road: reading, usage, item, bill."],
      ["It is held in a hierarchy", "The service is secondary and its main meter is not done."],
      ["The service is terminated, or a billed gap exists", "A terminated service is not billed. A gap means an earlier period is missing."],
    ] },
    { sym: "A child meter is not being billed", see: "Its item waits at the hierarchy status.", where: "Wrong Stuck Hierarchy", q: "STTOBILL09", causes: [
      ["The main meter has an anomaly", "Resolve the main first, but only after the children's anomalies are cleared."],
      ["A child has a pending anomaly", "One child anomaly holds the whole chain."],
      ["The hierarchy batch was not run", "It is run in two modes: children, then main."],
    ] },
    { sym: "A payment arrived but the bill is still open", see: "The customer says they paid and the balance did not move.", where: "All About OUC, then the payment tables", q: "ONLINE_COLLECTION", causes: [
      ["The payment landed as credit", "Look for a credit row on the account with status pending."],
      ["The payment was cancelled, reallocated or bounced", "The payment status says which. A bounced payment reopens the notice."],
      ["The lot is not processed", "The lot has to reach processed before its payments are applied."],
      ["It was tied to another notice or bill", "The payment-to-bill table shows exactly where the money went."],
    ] },
    { sym: "A customer has credit that is not being used", see: "Credit is pending while a bill is open.", where: "All About OUC", q: "REMAINING_AMOUNT", causes: [
      ["The daily credit batch has not run", "It applies credits automatically."],
      ["A manual-allocation lock is on", "That lock stops automatic application of credit."],
    ] },
    { sym: "An account was cut, or was not cut", see: "A cut order exists, or the account stays connected after the due date.", where: "Dunning", q: "INCMSCLD35", causes: [
      ["Its unpaid group has not reached the cut state", "Read the group's state and the trigger date of its next step."],
      ["An exemption lock protects it", "Collection and cutoff exemption locks stop the step."],
      ["The stay in the state is not over", "The minimum stay days of the state decide the next date."],
      ["The cut order was cancelled", "A batch cancels final-cut orders past their date."],
    ] },
    { sym: "A rebilling is stuck", see: "The claimed bill is not replaced.", where: "Rebilling Monitor", q: "REBILLED_BILL", causes: [
      ["The activity is anomalous", "Its status says anomalous. The batch retries it on the next run."],
      ["A mass rebilling is still in progress", "Wait for the in-progress state to finish."],
    ] },
    { sym: "A bill is estimated and the customer asks why", see: "The bill carries the estimated flag.", where: "Reading Validation", q: "IND_ESTIMATE", causes: [
      ["The reader could not read", "The no-read code decided to estimate."],
      ["The method that answered", "The reading stores the id of the estimation method that gave the value."],
    ] },
    { sym: "A move-in is done but nothing is billed", see: "The service is pending and the account is inactive.", where: "Service Requests", q: "SERACT0003", causes: [
      ["The field order was not resolved", "Activation by field order happens only when the order is resolved."],
      ["It activates on a date", "Non-utility and sanitary services use a scheduled date when there is no order."],
      ["The first billing date is in the future", "The first bill date is set at activation."],
    ] },
    { sym: "A direct debit is not working", see: "The account stays over the counter, or debits are not sent.", where: "All About OUC", q: "COLL_BY_ACCOUNT", causes: [
      ["The case was rejected", "A pending cancel, a legal case, or an account already domiciled."],
      ["The bank did not acknowledge", "The send step fails without an acknowledgement."],
      ["The staging row is not processed", "The account switches only after the staging row is processed."],
    ] },
    { sym: "The wrong tariff is on a bill", see: "The price does not match what the customer should pay.", where: "All About OUC", q: "ID_FARE", causes: [
      ["The billing service points to a different fare", "Read the fare on the billing service, and its history for changes."],
      ["The fare period does not cover the dates", "The period valid for the billing dates is the one used."],
      ["An optional concept is missing", "Optional concepts are included only when the contract asks."],
    ] },
    { sym: "A one-time charge was not billed", see: "A fee or deposit is missing.", where: "All About OUC", q: "CHASTA", causes: [
      ["The charge went anomalous in its lot", "Read the lot and the charge status."],
      ["A billing lock on the contracted service", "The lot batch respects it."],
    ] },
  ];

  // ---- entity map: one plain sentence per table, plus when to look at it ----
  P.entities = {
    customer: { what: "The person or company. One customer can hold several accounts, and can own a supply without being the one who pays for it.", ask: "Look here to find who someone is and which accounts they hold." },
    account: { what: "What the customer pays through. Bills, payments, locks and cuts all attach to the account, not to the person.", ask: "Start here for any 'why was this customer billed, cut or not billed' question." },
    contract: { what: "The agreement for an address. It groups the customer's services and is found or created at move-in.", ask: "Look here to see which services belong together." },
    cs: { what: "One service the customer takes, such as water or electricity, at one address. It points to its supply point, not to a meter.", ask: "A service stuck as pending, or a drop that did not finish, is read here." },
    bs: { what: "The billing side of a service: which tariff it uses and how often it is billed. The tariff lives here, not on the contracted service.", ask: "To find the tariff of a service, read this row, then its history for changes." },
    fare: { what: "The tariff. It is a tree of periods, charge types and tiers. The fare row itself holds no price.", ask: "A wrong price means checking the fare period for the dates, then the calculation module." },
    offered: { what: "The catalogue of services the company sells; only seven rows. It also says whether a service is prepaid and which fares it allows.", ask: "Look here to see why a fare is or is not offered, or whether a service is prepaid." },
    supply: { what: "The physical connection at an address. It exists before any customer arrives and can be owned by someone other than the payer.", ask: "Use it to link an address to its services." },
    ss: { what: "The supply point for one service type at a connection. A service reaches a meter only through it. NISS is its business code.", ask: "The bridge between commercial data and meters. Most 'which meter belongs to this service' answers go through it." },
    mp: { what: "The place where a meter is read. Several can share one sector supply, and a main one can feed child ones in a hierarchy.", ask: "Look here for hierarchies, locked points and which meter is on a point." },
    device: { what: "The meter itself, and the history of where it was installed and removed. An open link row with no removal date is the meter on the point now.", ask: "Look here to see which meter was where, and when." },
    period: { what: "One billing period of the calendar. The reading cycle, not the period, carries the status.", ask: "Check the cycle status to see whether a period is open, being read or closed." },
    reading: { what: "One meter value for one period. The previous and the current value share one row.", ask: "Read it to see where a reading is stuck: pending validation, anomalous, usage calculated, sent to bill." },
    itb: { what: "What billing reads. One row per billing service and period, carrying the usage waiting to be billed.", ask: "A service with a reading but no bill: look at its item status first." },
    bill: { what: "The calculated charge for a period. Credit notes and refunds are bills of another type.", ask: "Look at the billing status to see whether it is conformed, issued, collected or cancelled." },
    notice: { what: "What the customer actually receives. It groups bills and becomes overdue if unpaid. Before it exists a draft row stands in for it.", ask: "A bill not issued is usually missing a notice. Check the draft row and the account locks." },
    payment: { what: "Money that arrived, plus the rows that tie it to notices and bills. That second table is the proof of where the money went.", ask: "'The customer paid' questions: find the payment, then where it was allocated." },
    credit: { what: "Money held for the customer because it did not match a bill: overpayments, moved payments, transfers.", ask: "A paid customer who still has a balance may have unused credit here." },
    debt: { what: "The collection ladder an unpaid account walks: reminder, tag, cut, agency. Each step has a date.", ask: "To know why an account was or was not cut, read its group state and next step date." },
  };

  // ---- batches: one plain sentence per area ----
  P.batchIntro = {
    "Readings": "These create the empty readings each cycle and bring in values from the handheld, the Route App and the smart-meter system.",
    "Usage and billing": "The usual order is: calculate usage, then create bills. The retry and resolve batches release parked readings. The rest handle rebilling and special bills.",
    "Issuance": "Run in this order: select the accounts and write drafts, create the notices, then clean up the drafts.",
    "Payments": "Bank files and cards come in through a reception batch, then a processing batch. A daily batch applies any credit.",
    "Debt and dunning": "Run in this order: mark notices overdue, create the unpaid groups, check exemptions, move the groups. Letters and agency files follow.",
    "One-time charges": "One batch loads the lot file, the next prices and bills each charge.",
    "Other": "Timed locks, incoming requests and campaigns.",
  };
})();
