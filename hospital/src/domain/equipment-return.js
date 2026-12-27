// Returning a patient's equipment. Imports nothing, so that discharge (patients.js) can use it as well as
// equipment.js, which imports patients.js.

// Ends every open assignment of the patient. Must run inside a commit, through its `afterLog`.
export function returnAllFor(st, patientId, at, afterLog, actor, db) {
  for (const item of st.equipment) {
    const assignment = item.assignments.at(-1);
    if (assignment?.patientId !== patientId || assignment.to !== null) continue;
    assignment.to = at;
    afterLog(() => db.log(actor, 'equipment-returned', patientId, `Equipment returned: ${item.id}`));
  }
}
