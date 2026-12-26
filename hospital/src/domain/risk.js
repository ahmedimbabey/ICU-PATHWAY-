// Scored risk assessments and when they fall due on the ward. Status is worked out on read.
import { assertCan } from '../roles.js';
import { RISK_TOOLS, RISK_FIRST_DUE_MIN, RISK_OVERDUE_MIN } from '../data/ward.js';
import { getPatient, guardActive } from './patients.js';
import { wardStayStart } from './obs.js';

const MIN = 60_000;

function toolFor(toolId) {
  if (!Object.hasOwn(RISK_TOOLS, toolId)) throw new Error('Unknown risk tool');
  return RISK_TOOLS[toolId];
}

// `answers` is { <itemId>: <option index> }, one for every item of the tool.
export function scoreRisk(toolId, answers) {
  const tool = toolFor(toolId);
  if (Object.keys(answers ?? {}).some(key => !tool.items.some(i => i.id === key))) throw new Error('Unknown answer');
  let total = 0;
  for (const item of tool.items) {
    const index = answers?.[item.id];
    if (!Number.isInteger(index) || !item.options[index]) throw new Error(`Answer required: ${item.label}`);
    total += item.options[index].points;
  }
  return { total, level: tool.levels.find(l => total >= l.min && total <= l.max).label };
}

// Allowed in any unit.
export function recordRisk(db, actor, patientId, toolId, answers) {
  assertCan(actor, 'riskAssessment');
  guardActive(getPatient(db, patientId));
  const { total, level } = scoreRisk(toolId, answers);
  const summary = `Risk assessment: ${RISK_TOOLS[toolId].name.split(' ')[0]} ${total} ${level}`;
  const id = db.commit(actor, 'risk-assessment', patientId, summary, st => {
    const record = {
      id: db.id('r'), patientId, tool: toolId, at: db.now().toISOString(), by: { name: actor.name, role: actor.role },
      answers: { ...answers }, total, level,
    };
    st.riskAssessments.push(record);
    return record.id;
  });
  return structuredClone(db.state.riskAssessments.find(r => r.id === id));
}

// Oldest first.
export function riskHistory(db, patientId, toolId) {
  return structuredClone(db.state.riskAssessments.filter(r => r.patientId === patientId && r.tool === toolId));
}

// null unless the patient is on the ward. Only assessments made since arrival count: `last` is null, and
// the tool is due RISK_FIRST_DUE_MIN after arrival, until there is one.
export function riskStatus(db, patient, now) {
  const arrived = wardStayStart(patient);
  if (arrived === null) return null;
  const tools = Object.fromEntries(Object.values(RISK_TOOLS).map(tool => {
    const last = riskHistory(db, patient.id, tool.id).findLast(r => Date.parse(r.at) >= Date.parse(arrived)) ?? null;
    const due = last ? Date.parse(last.at) + tool.redoMin * MIN : Date.parse(arrived) + RISK_FIRST_DUE_MIN * MIN;
    const past = now.getTime() - due;
    const state = past < 0 ? 'ok' : past > RISK_OVERDUE_MIN * MIN ? 'overdue' : 'due';
    return [tool.id, { last, dueAt: new Date(due).toISOString(), state }];
  }));
  return { tools, anyDue: Object.values(tools).some(t => t.state !== 'ok') };
}
