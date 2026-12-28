# Hospital record prototype

A browser-only, clickable prototype that follows sample patients from admission to discharge across the ER, Medical Ward and ICU: doctor and nursing notes, vitals, labs, radiology, consultations, pharmacy (with verification before the MAR), bedside procedures with signed consent, operating theatre lists and records, histopathology specimens and reports, supplies with store stock, equipment tracking, a running bill in Egyptian pounds with insurance, invoices and payments, department order queues, and per-unit care bundles with compliance reporting.

> **Prototype — sample data only, not for clinical use.** This text is shown on every screen. All patients and staff are fictional.

There is no build step and no dependencies. Data lives in your browser (`localStorage`); there is no server-side storage.

## Open it locally

From the repository root:

```
python3 -m http.server 8000
```

Then open <http://localhost:8000/hospital/>. (ES modules need http, not `file://`.)

## Roles

Sign in with a staff ID and password; what you can do depends on the account's role. Use **Sign out** in the top bar to change person. Demo accounts (also listed on the sign-in page) start with the password `demo1234` (Reset demo data restores it):

| Staff ID | Name | Role |
|---|---|---|
| D1001 | Dr. Aldous Quill | Doctor |
| D1002 | Dr. Juno Harrow | Doctor |
| N2001 | Nurse Brindle Fenn | Nurse |
| P3001 | Pharm. Corva Lund | Pharmacist |
| L4001 | Lab Tech Dorin Vale | Laboratory |
| R5001 | Dr. Elara Moss (Radiology) | Radiology |
| A9001 | Admin Fenwick Rook | Admin |
| C6001 | Dr. Gideon Marsh | Consultant — Cardiology |
| C6002 | Dr. Hester Wynn | Consultant — Nephrology |
| C6003 | Dr. Ignatius Thorn | Consultant — Infectious Diseases |
| S7001 | Dr. Orrin Vance | Surgeon |
| S7002 | Dr. Petra Sollis | Surgeon |
| A8001 | Dr. Linus Carrow | Anaesthetist |
| T8101 | Nurse Wren Hollow | Theatre nurse |
| H4101 | Dr. Mira Osk | Pathologist |
| F7001 | Finance Nadia Crane | Finance |

The admin has a **Staff** page to add staff and reset passwords.

| Role | What they do |
|---|---|
| Doctor | ER triage, mark seen and decide disposition; admit, transfer and discharge; doctor notes; place orders; record vitals; tick bundle items and start/end events; take consent, plan and record procedures, time-out; shift handover; log supplies used; assign and return equipment |
| Nurse | ER triage and bed assignment; nursing notes; record vitals; give doses on the MAR; tick bundle items and start/end events; procedure time-out; pre-op checklist; shift handover; log supplies used; assign and return equipment |
| Pharmacist | Pharmacy queue: verify or reject medication orders (allergy warnings shown) |
| Lab | Lab queue: enter results; Histopathology queue: receive specimens |
| Radiology | Radiology queue: write reports |
| Consultant | Consult queue: reply to consultation requests (per specialty) |
| Admin | Admit and transfer patients; view the audit log; manage staff accounts; restock stores; edit prices; see each patient's charges and the Accounts page |
| Surgeon | A doctor: doctor notes, orders, vitals, procedure and transfusion consent, procedures. Books, moves, reorders and cancels operations; surgical consent; WHO checklist; operation note; **Items used** on cases |
| Anaesthetist | A doctor: doctor notes, orders, vitals, procedure and transfusion consent, procedures. Anaesthesia consent; WHO checklist; recovery override; anaesthesia record |
| Theatre nurse | Pre-op checklist; WHO checklist; logging and labelling specimens; recovery (arrival, Aldrete score, discharge); **Items used** on cases; logging supplies on a chart |
| Pathologist | Histopathology queue: frozen section results, reports and addenda. Not a doctor for notes, orders or consent |
| Finance | Each patient's charges and the Accounts page; insurance and pre-approvals; voids and manual lines; invoices, payments and receipts |

Everyone can read charts, the Theatres page and the compliance page. Surgeons, anaesthetists and theatre nurses start on the Theatres page, the pathologist on the Histopathology queue and finance on the Accounts page. Doctors (including surgeons and anaesthetists) mark histology reports reviewed. The audit page is admin-only.

## Draft notes

On the Doctor notes and Nursing notes tabs, **Save draft** keeps a half-written note to finish later. Only its author sees it, in **My drafts** at the top of that tab, with **Continue**, **Sign** and **Delete**. A draft is not part of the record until signed: it is not in the note list, timeline, discharge summary or handover. A signed note is timed at signing and cannot be changed (use an addendum). Discharge discards the patient's drafts.

## NEWS2

The NEWS2 early warning score appears in the unit board column (with an alert chip for Medium and High), in the patient header (band, response, trend against the previous complete set) and in the Vitals tab for each set. The board, header and handover show when the score was taken, and warn **Newer incomplete set** with its time if a later partial set has been recorded, so an older score is not read as current. A patient with no vitals shows "No vitals".

- Tick **On oxygen** on the vitals form if the patient is on oxygen; unticked means air. The box starts as it was in the patient's latest set.
- Consciousness comes from GCS: 15 counts as Alert, below 15 as not alert.
- A set missing respiratory rate, SpO₂, systolic BP, pulse, temperature or GCS scores "—" (Incomplete set).
- SpO₂ Scale 1 only; there is no Scale 2 for hypercapnic patients.

## ER

**Triage.** Nurses and doctors use **Triage** on the ER board to register an arrival: name, sex, date of birth, arrival mode, chief complaint and CTAS level, with optional allergies, bed, first vitals and **Suspected infection**. With no bed the patient is **Waiting**. An **Unidentified patient** is named `Unknown patient <n>`, may have no date of birth (age shows `?`), and can be identified later with **Update identity** (doctor or admin). The arrival time can be set up to 12 hours back; every ER clock counts from it. A patient admitted to the ER without triage shows **Not triaged** and can be triaged from the chart.

**CTAS targets** (time from arrival to being seen by a doctor):

| Level | Name | Colour | Target |
|---|---|---|---|
| 1 | Resuscitation | blue | immediate |
| 2 | Emergent | red | 15 min |
| 3 | Urgent | yellow | 30 min |
| 4 | Less urgent | green | 60 min |
| 5 | Non-urgent | white | 120 min |

**On the chart.** The ER line and panel offer re-triage, **Seen by doctor** (doctors), a disposition of discharge home, admit to Ward or admit to ICU (doctors; this also marks the patient seen if not already), **Assign bed** for a waiting patient, and **Left without being seen** (before a doctor has seen them). A patient who left without being seen moves to the Discharged list, labelled so, with no discharge summary.

**Board.** Waiting and bedded patients are listed together: not yet seen first, by CTAS level then arrival; then seen patients by arrival; untriaged patients last. The summary line counts patients waiting without a bed, not yet seen and boarding, and gives the longest stay. Flags, updated when the page is redrawn:

- **Not seen:** amber from 75 % of the CTAS target, red once past it. CTAS 1 is red until seen.
- **In ER:** amber from 4 h, red from 6 h.
- **Boarding:** a patient to be admitted shows **Awaiting Ward bed** or **Awaiting ICU bed** with the time since the decision.

**Sepsis screen.** Positive when infection is suspected and either qSOFA ≥ 2 (respiratory rate ≥ 22, systolic BP ≤ 100, GCS < 15) or NEWS2 ≥ 5. It is not valid under 16; a patient of unknown age is screened as an adult and marked **(age unknown)**. It shows as incomplete if the vitals needed are missing. A positive screen shows a banner on the chart, a chip on the board and a **Start sepsis pathway** button; nothing starts on its own.

**Handover.** ER cards add the CTAS level, time in the ER, whether the patient has been seen, the disposition or boarding status, and any positive sepsis screen.

The CTAS targets, the 4 h and 6 h thresholds and the complaint list are placeholders in `src/data/er.js`. The nurse chooses the CTAS level; there is no decision support.

## Ward

**Obs schedule.** Each ward patient has a next-obs-due time: the latest complete vitals set of this ward stay plus an interval set by its NEWS2. With no complete set since arriving on the ward, obs are due at arrival; a partial set does not reset the clock.

| NEWS2 | Frequency |
|---|---|
| 0 | 12-hourly |
| 1–4 | 4-hourly |
| 3 in a single parameter (total 4 or less), or 5–6 | Hourly |
| 7 or more | Continuous (every 15 min) |

A doctor can override the frequency on the chart, for a set time or until cancelled. A set that opens or raises an escalation ends an override that is less frequent than NEWS2 asks.

**Escalation.** NEWS2 5–6, or 3 in a single parameter, opens an **Urgent** escalation; 7 or more an **Emergency** one. A nurse or doctor records **Doctor informed** and a doctor records **Reviewed**, which closes it. Informed and reviewed are due within 30 and 60 min of the triggering set (urgent), or 15 and 30 min (emergency), and show red when late.

**Risk assessments.** Morse Fall Scale and Braden (redone every 24 h), Padua VTE (72 h) and MUST (7 days), scored on the chart. Each is first due 24 h after arriving on the ward. They can also be recorded in the ER and ICU.

**Discharge planning.** A doctor sets the expected discharge date and **Medically fit**; nurses and doctors tick the checklist. Discharging with items left shows a warning but is not blocked. The plan is cleared when the patient leaves the ward.

**Board.** The Ward board adds **Obs due** (amber within 30 min, red once overdue), **Escalation**, **Risk** (falls risk Moderate or High, Braden Mild or worse, and **Risk due**) and **Discharge**. Open emergency escalations are listed first, then urgent ones, then overdue obs, then the rest by bed. The summary line counts overdue obs, open escalations, patients with a risk assessment due and patients going home today. The board is updated when the page is redrawn.

**Handover.** Ward cards add the obs frequency and next due time, the open escalation or the last review in that shift, all four risk levels and the discharge plan.

The intervals, response targets, risk tools and checklist are placeholders in `src/data/ward.js`.

## Procedures and consent

The **Procedures** tab of a chart holds the patient's procedure records and consents. Doctors plan procedures, take consent and record the outcome; nurses and doctors do the time-out; everyone can read them.

**Flow.** A procedure is **planned** (procedure, side and site where they apply, indication, urgency: Elective, Urgent or Emergency), then the **time-out** checklist is ticked, then it is recorded as **done** (operator, assistant, start and end, attempts, complications, specimens, technique) or **abandoned** with a reason from a list. A procedure that creates a line or tube also asks **Device in place**; answered yes, the line or tube event starts when the record is saved, timed at the end of the procedure, with its bundles and day count. If that event is already active the procedure is still saved and notes that the device was already recorded.

**Consent** is signed on the screen by the patient or other consenter, a witness, an interpreter when one is used, and the doctor. Written consent needs a witness; for verbal consent only the doctor signs and a witness is optional. A patient with capacity who cannot sign is recorded as such, and the witness signature is then required. A signed consent is never edited: withdraw it and take a new one. It is valid for 30 days, for one procedure, on one side, in the current admission. Abandoning a procedure as **Patient declined** or **Entered in error** also withdraws its linked, unused consent. **View** and **Print** show it on a page of its own.

**Signatures are drawings stored in the browser. They are not legally verified electronic signatures:** there is no identity check, trusted timestamp or tamper protection.

**The gate.** A procedure that needs consent cannot be timed out until a valid consent is linked to it, and cannot be recorded as done if that consent has since been withdrawn or has expired. The app refuses it, not only the screen. The time-out needs every item ticked, and a change of consent starts it again. A procedure that is not an emergency cannot start before its time-out, or more than 2 hours after it: the card then says **Time-out expired — repeat it** and offers **Repeat time-out**. One that started within the 2 hours can still be recorded later.

**Emergency consent.** Only for a procedure planned as **Emergency**, and only from that procedure: a reason from a list, and the signatures of the signed-in doctor and a second doctor, who picks their name and signs on the same screen with no password. The sample second doctor is **D1002** (Dr. Juno Harrow). It does not expire while the procedure is open and linked to it. An emergency procedure may have started before its time-out and consent, but both must be recorded before it can be saved as done.

**Lines a patient arrives with.** Use **Record device already in place** on the **Bundles** tab for a line or tube that was in before the patient came to you. It records the event only, with no consent or procedure record. A procedure your team performs belongs on the Procedures tab.

**Boards and handover.** Every unit board shows **Consent pending** (a planned procedure with no valid consent) and **Emergency procedure** (one done in the last 24 h) in Alerts. Handover cards list the procedures done in the shift, with complications, and those still planned, with their status. After discharge, planned procedures show **Not done — discharged** and can no longer be changed.

The catalogue, its consent requirements, the risks, benefits and alternatives, the lists, the time-out checklist, the 30 days and the 2 hours are placeholders in `src/data/procedures.js`.

## Operating theatre

The **Theatres** page shows one list per theatre for a day: **Previous day**, **Today**, **Next day** or a chosen date. Each case has its position, estimated start, patient, operation and side, urgency, surgeon, status and what is ready (surgical, anaesthesia and blood consent, pre-op). A summary counts the day's cases, those waiting for consent, patients in theatre (signed in and not yet out of recovery) and cancellations. Each patient's cases are worked on the **Surgery** tab of their chart.

**Flow.** A surgeon **books** a case (operation, side, urgency, theatre, date up to 60 days ahead, anaesthesia, blood likely, minutes, indication, surgeon and anaesthetist). A nurse completes the **pre-op checklist**. The theatre team ticks the WHO checklist in order: **sign in**, **time out**, **sign out**. The surgeon writes the **operation note** (written once; corrections are addenda). A theatre nurse records **arrival in recovery** and **Aldrete** scores, and discharges the patient back to their unit, or to ICU, when the latest score is 9 or more (or an anaesthetist overrides) and the note is written. A case can be cancelled, with a reason, until sign in is complete.

**Consent before the operating room.** Surgical consent (surgeon), which lists the additional procedures that may be needed; anaesthesia consent (anaesthetist), not needed for a local anaesthetic; and transfusion consent when blood is likely. Sign in is refused before the date of the case, and until the pre-op checklist is done and each required consent is linked and valid. One consent cannot be linked to an open theatre case and an open bedside procedure at once. For an **Emergency** case two doctors can sign instead (this covers blood only for a life-threatening emergency), and the pre-op checklist can be skipped.

**Consent in the operating room.** The operation note states how any unplanned additional procedure was consented: **none**, **covered by consent** (picked from the consented list), **life-threatening** (a second doctor agrees) or **not done — needs consent after waking**, which stays flagged until a surgeon records that it was discussed with the patient.

**The patient keeps their bed** while in theatre and recovery: there is no theatre unit, and the case status says where they are. Discharging to ICU raises **ICU transfer needed** until a doctor transfers them.

**Scheduling is a simple list.** A new case goes to the end of its theatre's list for that day, an Emergency to the top; surgeons move cases with ▲ ▼ until sign in, but not on a past list. Start times are estimates: 08:00 plus the minutes of the cases before, cancelled ones skipped. There are no sessions, rosters or clash checks.

**Boards and handover.** Unit boards show **Theatre today** (or the date of a case left over from an earlier day), **In theatre**, **Consent needed after surgery** and **ICU transfer needed** in Alerts; **Consent pending** also covers a case booked for today or tomorrow without its consents. Handover cards list the operations done in the shift (complications and any additional procedure, or abandoned) and those of today and tomorrow, with status.

**Sample data.** Today's lists hold cases at each stage, including an emergency laparotomy from the ER; there is one case yesterday waiting for consent after waking and two tomorrow. The times are set back from when the data is made, so just after midnight some of today's cases show steps timed the previous evening.

The theatres, operations, anaesthesia types and risks, checklists, lists and Aldrete wording are placeholders in `src/data/theatre.js`.

### Anaesthesia record

Each theatre case has one record, in the **Anaesthesia** block of the case on the Surgery tab. Anaesthetists write it (any of them, on any case); everyone else reads it. A case under **Local** anaesthesia has none. It has four parts, followed by addenda:

- **Pre-op assessment**: ASA grade (with E for emergency), Mallampati, mouth opening, neck movement, dentition, weight and height (with BMI), conditions, airway plan and risks discussed, shown with the patient's allergies, fasting times and booked anaesthesia. **Save** keeps it in progress; **Complete** needs the airway findings, ASA, weight and airway plan. Once saved, it is changed with **Edit assessment**; editing a complete one, Enter (or **Complete**) keeps it complete and **Save** makes it in progress again. A complete assessment is locked once induction is recorded.
- **Induction and airway**: recorded once, after WHO sign in: time, airway device and, for a tube, laryngoscopy grade and attempts; site, needle and side for a spinal, epidural or regional block.
- **Intra-operative chart**: timed entries for vitals, drugs, fluids and blood, losses, ventilator settings and events, from sign in until the end is signed, with graphs and totals under **Chart** (folded away after the end). Each entry is one line; the block lists the latest 10, with **Show all**. A drug matching an allergy is refused unless **Given despite allergy** is ticked.
- **End of anaesthetic** (behind **End anaesthetic**): time, airway, patient state, the theatre nurse taking over, recovery instructions and handover note. It is signed once; after that only addenda can be added (**Add addendum**), and a mistaken entry can still be struck out by its author within 2 hours.

**Times.** Each time box shows the time the form was drawn. Left as it is, it records the time you save, as the hint under it says; a time typed into it is kept.

**Not on the medicines chart or the bill.** Drugs and fluids on this record are not orders or doses: they do not go to pharmacy or take stock, and the bill keeps the one anaesthesia fee per case.

**Mistakes.** The person who added a chart entry can strike it out (**Strike out**) within 2 hours of adding it. It stays visible, struck through as **Entered in error**, and leaves the totals and graphs.

**Flags.** **Anaesthetic assessment not complete** (until the end is signed), **Anaesthetic record open** (after WHO sign out, also on the Theatres page) and, in the block, **No vitals for over 5 minutes** (counted from the later of induction and the latest vitals). They are reminders: nothing in the theatre flow waits for the record.

**Print.** **Print anaesthetic record** opens a page with the whole record and a **Print** button.

The sample data has one full finished record, one still open for the patient in theatre, and a short finished record for each other signed-out case. The lists, ranges and default units and routes are placeholders in `src/data/anaesthesia.js`.

## Histopathology

Tissue sent to the laboratory, from an operation or from a bedside procedure. Each case or procedure has one request (`H-yy-NNNN`) and one report; each specimen has its own label (`H-yy-NNNN-A`, `-B` …).

**Two kinds of specimen.**
- **Routine** (most): logged when it is taken, with site, description, container, number of pots and time. It is sent when sign out is complete (or when the procedure is recorded done or abandoned), then reported in full.
- **Frozen section**: taken during an operation, while the patient is still asleep. It is sent as soon as it is logged and goes to the top of the queue in red, with the minutes since it was sent. The pathologist records a rapid result (for example **Margins clear**) and which surgeon was told; it shows on the case card at once. After 20 minutes without one it is marked **Frozen section overdue**. The same tissue still gets the full report.

**Who does what.**
- **Theatre nurse or surgeon**: **Log specimen** in the **Specimens** block of the case on the Surgery tab, between time out and sign out; **Confirm labelled** for each; **Print label** (label number, patient, MRN, date of birth, site and date). The sign-out item **Specimens labelled** cannot be ticked until every specimen is confirmed. Once anything is logged, the operation note lists it and no longer asks about specimens.
- **Doctors** do the same for a bedside procedure, on the Procedures tab, from its time-out until 2 hours after it is recorded done.
- **Lab** (L4001): **Histopathology** in the top bar, **Receive**, with the time and any problem (Unlabelled, Leaking, Wrong container, No request form). A surgeon or other doctor records **Resolve** for a problem.
- **Pathologist** (H4101): the frozen results, then **Report** once the operation or procedure is over and every routine specimen is received: macroscopic and microscopic description, diagnosis, comment and **Urgent / unexpected finding**. A report is written once; later additions are dated addenda.
- **Doctors**: **Reviewed** on the report. An addendum asks for review again.

**Where it shows.** Reports are on the Specimens block and under **Histopathology** on the Labs tab. The chart header and unit boards show **Histology pending**, **Frozen section pending**, **Histology reported — review**, **Urgent histology** and **Specimen problem**; the Theatres page shows **Frozen section pending** on the case. Handover cards list histology pending, reports awaiting review and urgent findings.

**After discharge** the team can no longer write: unsent specimens are sent, the lab and the pathologist carry on, and the review and problem chips are not shown. An open problem stays in the Histopathology queue.

**Sample data.** A reviewed appendix, a gallbladder waiting for its report, a skin lesion just sent, a frozen section from the operation in progress, an urgent unexpected finding waiting for review and a specimen received leaking.

The specimen sites, containers, frozen results, receipt problems and the 20 minutes are placeholders in `src/data/histology.js`.

## Supplies and equipment

The **Supplies & equipment** tab of a chart lists what has been used on the patient and the equipment assigned to them.

**Supplies.** Nurses, theatre nurses and doctors use **Log item** (quantity 1 to 50). It is taken from the store of the area the patient is in: ICU, Ward or ER store. On a theatre case the **Items used** block takes it from the Theatre store; a theatre nurse or surgeon logs there from sign in until sign out. A store never goes below zero: using more than it holds is refused until the admin restocks.

**Stock page** (nurses, theatre nurses, admin): every item in every store, with **Low** below the minimum (10). The admin has **Restock**.

**Equipment.** Nurses and doctors assign a numbered item (ventilator, infusion pump, monitor, BiPAP machine, compression device) from the chart and **Return** it from the chart or the **Equipment** page. One item is with one patient at a time. Discharge returns everything the patient has. The **Equipment** page (nurses, doctors, admin) shows each item, free or with whom, and for how many days; the admin can only look.

**Logged in error.** Whoever logged a supply use or assigned an item can **Reverse** it within 2 hours. The record stays, marked **Reversed**, a reversed use goes back into stock, and neither is billed.

## Charges

Prices are in Egyptian pounds (`EGP 1,234`, whole pounds). They are invented sample prices. The admin edits them on the **Prices** page.

The **Charges** tab of a chart (admin and finance) is a running bill worked out from the chart each time it is opened; nothing is entered twice. It covers bed days (one per midnight on the ICU or Ward, at least one per stay) and ER visits (triaged or not), resulted labs, reported imaging, answered consults, given doses and days of continuous infusion, procedures done, signed-out operations with theatre time, anaesthesia and recovery (an operation signed in but not signed out before discharge bills theatre time up to discharge and the anaesthetic only), histology, supplies and started days of equipment. It is a **running estimate, not an invoice**: it follows the current price list, so changing a price changes bills already on screen. A line with no price reads **Not priced** and adds nothing.

Finance turns the running bill into invoices (below).

The supply items and stores are in `src/data/supplies.js`, the equipment types and counts in `src/data/equipment.js` and the starting prices in `src/data/prices.js`.

## Finance

Sign in as **F7001**. The insurers, policies and amounts are invented. Finance does its work on the **Charges** tab of a chart, discharged patients included; the admin sees the same tab and the Accounts page read-only. **Money never blocks clinical work:** no operation or admission waits for insurance, an approval or a payment.

**Insurance.** A patient is **Self-pay** unless finance records an insurer, policy number, cover (1–100 %; the patient pays the rest) and an optional limit. It is locked while the patient has an invoice; cancelling every invoice unlocks it.

**Pre-approvals.** For an insured patient, finance records a request for one operation or one ICU stay, then the insurer's answer: **Approved**, **Partial** or **Declined**. It only changes the split: the insurer pays no more than the approved amount for that operation or stay, and the patient pays the excess. An invoice holding lines of an operation or stay whose request is still unanswered cannot be issued until the answer is recorded, and once an invoice has applied an answer it is locked (**Settled on** the invoice) unless that invoice is cancelled. An operation or stay with no request has normal cover. Planned operations without one are listed as a reminder; a missing or declined approval does not block surgery.

**Before invoicing.** A line not yet invoiced can be **voided** (with a reason from a list, and undone; a void covers only what was not invoiced when it was made, so cancelling an earlier invoice brings its quantity back to invoice), and a **manual line** can be added from the price list. **Preview split** shows what the next invoice would be.

**Invoices** (`INV-yyyy-NNNN`) take every line not yet invoiced and not voided, and freeze those lines with their prices, the insurance and the split: later price changes, documentation and insurance edits never change an issued invoice. Later charges, including further days of an open stay, go on the next invoice. A line with no price blocks issuing until it is priced or voided. An invoice of EGP 0 (corrections that net out) is issued as paid.

**Corrections and cancelling.** If a charge falls after it was invoiced (a supply use reversed, say), the next invoice carries a negative correction row; if that would make a total or a share negative, cancel and re-issue instead (if the latest invoice has payments, reverse them first; the message says so). Only the latest invoice can be cancelled, with a reason, and only while no payment on it stands. Its lines are then billable again.

**Payments and receipts.** A payment is recorded against one invoice and one payer (patient or insurer), by cash, card or bank transfer, never above what that payer owes. Each has a receipt (`RCT-yyyy-NNNN`) with a printable page showing the balance left at the time. Whoever recorded a payment can reverse it within 2 hours; the record and receipt stay, marked **Reversed**.

**Accounts.** The **Accounts** page lists every share still unpaid, by age since the invoice was issued (0–30, 31–60 and over 60 days), with totals, and filters to patients, insurers or one insurer.

**Sample data.** Most patients are insured and a few pay for themselves; two operations have pre-approvals (one approved, one partial); a discharged patient has a part-paid invoice, a long-stay patient an older unpaid one, and one bill has a voided and a manual line.

The insurers are in `src/data/insurers.js`, and the reasons and payment methods in `src/data/finance.js`.

## Shift handover

Doctors and nurses have a **Handover** link in the top bar, with tabs for ER, Ward and ICU, covering the current shift (Day 07:00–19:00 or Night 19:00–07:00).

There is one card per active patient in bed order (waiting ER patients last): bed, name, age/sex, diagnosis, allergies, NEWS2, abnormal values from the newest vitals set (whenever it was taken), abnormal labs, doses given, held or refused this shift, pending orders and consults, procedures done this shift and planned (when there are any), operations done this shift and booked for today and tomorrow, histology pending or awaiting review, bundle items due or overdue, the latest signed nursing and doctor note this shift (first line), with any addendum signed since on its own **Addendum:** line, and a **Concerns / plan** line.

The concerns line belongs to one shift: saving again replaces it, showing who saved it and when, and the next shift starts empty. A page opened in one shift cannot save into the next: it reloads and asks you to check first. **Print** opens the browser's print dialog; controls are left off and each card is kept on one page. Only saved concerns are printed; you are asked first if some are unsaved.

**Show previous shift** opens the shift that just ended, read-only: its doses, notes, concerns, procedures and operations done, with the latest NEWS2, vitals, labs and orders. For the first hour of a shift the current page also shows a notice that the shift has changed, linking to it. Both cover the patients in the unit now.

The top-bar **Handover** link opens the unit you are viewing, otherwise ICU.

Data saved in the browser by an earlier version of the prototype is replaced, once, by the new sample data the first time this version loads; anything entered in the old data is lost. **Reset demo data** works as before.

## ICU

**ICU chart tab.** A patient in the ICU has an **ICU chart** tab: a 24-hour sheet from 07:00 to 07:00 with one column per hour. It shows vitals and RASS, ventilator settings, each running infusion, fluids in and out, and a running balance. Nurses and doctors record hourly observations (vitals and urine), fluids, ventilator settings (only while **Intubated / ventilated** is active) and rate changes, for the current or previous ICU day. Finished hours with no vitals or no urine are marked missing. A wrong fluid, ventilator or rate entry is marked **Entered in error**: it stays visible but no longer counts. After the patient leaves the ICU the tab is read-only.

**Infusions.** A doctor ticks **Continuous infusion** on a medication order, puts the concentration in the dose field and gives a starting rate in mL/h. It runs from pharmacist verification until it is discontinued or the patient is discharged; a rate of 0 pauses it. Continuous orders are not given as doses: the Medications tab lists them under **Infusions**, with the rate history and **Change rate**, in whichever unit the patient is in. The volume run counts towards intake.

**Lines and tubes.** Intubation, central line, urinary catheter, arterial line and feeding tube events can take a site and an earlier insertion time (up to 14 days back). They show the day in place, counting the insertion date as day 1, and turn amber with **review** from day 7 (ETT, CVC, arterial line), 3 (urinary catheter) or 14 (feeding tube). These are placeholder defaults, set in `src/data/bundles.js`.

**ICU board.** The ICU board adds **Vent**, **Drips**, **Lines**, **RASS** and **Balance** (this ICU day so far) after NEWS2, each value with its time or day count. A patient who is intubated with no ventilator settings charted shows **ETT · no settings**. The ER and Ward boards do not have them.

**Handover.** Cards for ICU patients add an **ICU** block with the same information. The current shift page shows the balance for the ICU day so far; the previous shift page shows the balance for that shift, with its times.

The steps in the ICU bundles (VAP, CLABSI, DVT, stress ulcer, CAUTI) are still placeholders.

## Reset demo data

Click **Reset demo data** in the top bar (confirm) to discard all changes and reload the sample patients.

## Editing the care bundles

Bundles are defined in `src/data/bundles.js`; no other code needs to change. Each entry in `BUNDLES`:

- `id` — unique short id (used in stored data and compliance).
- `name` — shown in the UI.
- `units` — where it applies: any of `'er'`, `'ward'`, `'icu'`.
- `trigger` — `'admission'` (starts when the patient arrives in one of its units) or `{ event: '<id>' }` (starts when a doctor or nurse starts that event; ids come from `EVENT_TYPES`).
- `frequency` — `'shift'` (07:00–19:00 and 19:00–07:00, local time), `'daily'` (07:00–07:00) or `'once'`.
- `dueMinutes` — for `'once'` bundles: minutes after start by which the items are due.
- `pathway` — optional pathway id; the bundle then links to `../#/p/<pathway>` in the main app.
- `status` — must stay `'draft'` until the bundle is clinically signed off. The UI shows a "Draft" tag.
- `items` — checklist `[{ id, text }]`; item ids are unique within the bundle.

Removing or renaming bundles is safe for the sample data: stored entries for bundles that no longer exist are ignored. If you change a bundle's `id`, old ticks for it no longer count.

**Adding an event type:** add `{ id, label }` to `EVENT_TYPES` in the same file, then use that `id` as `trigger: { event: id }` on one or more bundles.

## Tests

```
cd hospital && npm test            # domain tests (node --test)
node hospital/tests/e2e/smoke.mjs  # browser smoke test (needs Playwright + Chromium; run from the repo root)
```

## Known limits

- Data is stored per device and browser (`localStorage`); clearing site data erases it. If storage is blocked or full, a warning is shown and changes are lost when the page closes.
- Sign-in is a demo: there is no server, so the accounts and the password check are in the browser and anyone who reads the site's files can get in. Accounts are per browser; Reset demo data restores the 16 demo accounts and removes added ones.
- The app is meant for one tab at a time. When another tab saves, this one reloads and redraws, losing anything typed but not saved (the longer forms, such as consent, the operation note and specimen reports, are left open with a notice until saved or cancelled); a change made on out-of-date data is refused (**Changed in another tab — reloaded**).
- Bundle contents are drafts and placeholders. Not for clinical use.
- The pathways app's service worker (site root) may serve the pathways page instead of the hospital app on a very slow or offline connection for returning pathways users; reload when online.
