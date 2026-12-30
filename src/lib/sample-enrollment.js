// Token data for the sample enrollment summary the chat assistant can generate. Same tokens as
// scripts/portfolio-template.js and the portfolio's DocGen demo. Everything here is made up.

export const PROGRAMS = ['Housing Stability', 'Workforce Readiness', 'Youth Mentoring'];
export const STATUSES = ['Active', 'Waitlisted', 'Exited'];

const pick = (options, value, fallback) =>
  value?.trim() ? options.find((o) => o.toLowerCase() === value.trim().toLowerCase()) : fallback;

const mmddyyyy = (d) =>
  `${String(d.getUTCMonth() + 1).padStart(2, '0')}/${String(d.getUTCDate()).padStart(2, '0')}/${d.getUTCFullYear()}`;

/** @returns {{ data?: object, clientName?: string, program?: string, error?: string }} */
export function sampleEnrollment({ clientName, program, status } = {}, today = new Date()) {
  const chosenProgram = pick(PROGRAMS, program, PROGRAMS[0]);
  if (!chosenProgram) return { error: `The program must be one of: ${PROGRAMS.join(', ')}.` };
  const chosenStatus = pick(STATUSES, status, STATUSES[0]);
  if (!chosenStatus) return { error: `The status must be one of: ${STATUSES.join(', ')}.` };
  const name = clientName?.trim() || 'Jordan Rivera';

  return {
    clientName: name,
    program: chosenProgram,
    data: {
      EnrollmentNumber: 'PE-000123',
      GeneratedDate: mmddyyyy(today),
      ClientName: name,
      ClientDOB: '06/14/1990',
      ProgramName: chosenProgram,
      StartDate: '03/02/2026',
      ...Object.fromEntries(STATUSES.map((s) => [`IF_Status${s}`, s === chosenStatus])),
      IF_SvcCaseMgmt: true,
      IF_SvcRental: chosenProgram === 'Housing Stability',
      IF_SvcEmployment: chosenProgram === 'Workforce Readiness',
      IF_SvcTransport: chosenProgram === 'Youth Mentoring',
      IF_Consent: true,
      IF_ConsentBlank: false,
      IF_HasHousehold: true,
      HH: [
        { Name: 'Alex Rivera', Relationship: 'Spouse', Age: 34 },
        { Name: 'Sam Rivera', Relationship: 'Child', Age: 7 },
      ],
    },
  };
}
