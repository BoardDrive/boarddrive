/**
 * The documents behind the demo's seeded attachments.
 *
 * Bytes never live in localStorage: the meeting graph only stores metadata
 * (name, description, AI summary, privacy). Opening a file asks the shim for
 * `/demo/api/attachments/:id/file`, which looks the id up here and returns a
 * one-page PDF built in-process. There is no network and no stored blob.
 */

export interface DemoDocument {
  title: string;
  subtitle: string;
  paragraphs: string[];
  boardOnly?: boolean;
}

export const DEMO_DOCUMENTS: Record<string, DemoDocument> = {
  "demo-att-minutes": {
    title: "Minutes of the Regular Meeting",
    subtitle: "Board of Education — previous regular meeting",
    paragraphs: [
      "The Board of Education of Riverbend Community School District met in regular session at Riverbend High School. President Okafor called the meeting to order at 7:00 p.m. The Secretary called the roll. Members Ellery, Raman, Okafor, and Whitfield were present. Member Chen was absent.",
      "On a motion by Member Raman, seconded by Member Ellery, the Board approved the minutes of the prior regular meeting as presented. Motion carried 4-0.",
      "The Treasurer presented the monthly financial report. On a motion by Member Ellery, seconded by Member Raman, the Board approved the report and authorized payment of bills in the amount presented. Motion carried 4-0.",
      "The Superintendent reported on spring enrollment and the upcoming assessment window. No action was taken.",
      "There being no further business, the meeting adjourned at 8:42 p.m.",
    ],
  },
  "demo-att-treasurer": {
    title: "Treasurer's Report and Bills Payable",
    subtitle: "Month ended March 31, 2026",
    paragraphs: [
      "This report summarizes receipts, disbursements, and fund balances for the month, together with the schedule of bills presented for payment.",
      "Education Fund receipts were $2,184,400. Disbursements were $1,962,110. The ending balance is $4,812,055.",
      "Operations and Maintenance Fund receipts were $318,220. Disbursements were $291,400. The ending balance is $1,104,880.",
      "Bills payable presented with this report total $1,284,900.13. Major vendors include Midwest Energy, Riverbend Transportation Cooperative, and the food-service contract.",
      "All items on the bills list have been reviewed against purchase orders and receiving records. The Treasurer recommends approval.",
    ],
  },
  "demo-att-invoices": {
    title: "Detailed Vendor Invoice Register",
    subtitle: "Supporting detail — not published with the public packet",
    boardOnly: true,
    paragraphs: [
      "This register lists every invoice behind the bills payable total, including vendor tax identifiers and the account codes used to charge each payment. It is prepared for the Board and the business office. It is not part of the public packet.",
      "Several payments this month relate to pending personnel matters or to vendors whose invoices identify individual employees. Those lines are included here so the Board can see the full picture before authorizing payment, and they are withheld from the public list for that reason.",
      "Questions about any line should be directed to the business office before the meeting. Once the consent agenda is approved, these invoices are scheduled for the next payment run.",
    ],
  },
  "demo-att-fieldtrip": {
    title: "Field Trip Request — Grade 8 Science",
    subtitle: "Riverbend Nature Center — May 11-12",
    paragraphs: [
      "Eighth-grade science teachers request approval for a two-day trip to the Riverbend Nature Center for approximately 140 students. The program covers stream ecology and the unit on local watersheds.",
      "Transportation is by district bus. Substitute coverage has been arranged. Overnight lodging is in the Center's dormitory; three certified staff and four parent chaperones will be present overnight.",
      "The estimated cost to families is $45 per student. Scholarship funds from the education foundation will cover students who cannot pay. No student will be excluded for inability to pay.",
      "The Principal and the Assistant Superintendent for Curriculum recommend approval.",
    ],
  },
  "demo-att-calendar": {
    title: "2026-2027 School Calendar",
    subtitle: "Calendar committee recommendation — first student day August 19, 2026",
    paragraphs: [
      "The calendar committee met four times between October and February. It reviewed the regional cooperative calendar, staff survey results, and comments collected at two family forums.",
      "The recommended calendar preserves a full week at Thanksgiving. Institute days are placed on the Monday following each grading period. Winter break begins December 21 and instruction resumes January 5.",
      "The last student day is June 4, with June 5 held as an emergency day. The calendar provides 176 student attendance days and 180 teacher days, matching the prior year.",
      "If the Board adopts this calendar, it will be posted to the district website the following morning and sent to the regional office.",
    ],
  },
  "demo-att-bidtab": {
    title: "Bid Tabulation — Roof Replacement",
    subtitle: "Maple Street Elementary — bids opened April 2, 2026",
    paragraphs: [
      "Three bids were received and opened publicly in the District Office conference room. Attendance: the Director of Facilities, the architect of record, and a representative of each bidder.",
      "Kestrel Roofing: $846,500. Prairiehawk Construction: $911,200. Northline Roofing: $1,048,750.",
      "All three bidders acknowledged addenda 1 and 2. Kestrel Roofing submitted the required bid bond and is the low responsible bidder. The amount is within the capital-plan budget of $875,000.",
      "Work would begin the week after the last student day, with substantial completion before August 1. The architect's letter of recommendation is attached to the staff memorandum.",
    ],
  },
  "demo-att-staff-roof": {
    title: "Staff Recommendation — Roof Award",
    subtitle: "Confidential evaluation of bidders — Board only",
    boardOnly: true,
    paragraphs: [
      "This memorandum is for the Board in connection with the award. It is not part of the public packet. It discusses reference checks and a pending claim involving one of the bidders.",
      "Kestrel Roofing has completed three comparable school roofs in the region in the last five years. References from those districts were uniformly positive on schedule and punch-list closeout. Prairiehawk's recent work on the high school gym included a delay that the architect attributed to subcontractor coordination.",
      "Northline is the high bidder. The firm also has a pending warranty claim on a 2023 project in an adjacent district. Counsel advises that the claim is not disqualifying, but it is a reason not to look past a lower responsible bid.",
      "The administration recommends award to Kestrel Roofing in the amount of $846,500.",
    ],
  },
  "demo-att-literacy": {
    title: "K-2 Early Literacy Mid-Year Benchmark",
    subtitle: "Curriculum and Instruction — fourth quarter intervention plan",
    paragraphs: [
      "Mid-year benchmark results for kindergarten through grade 2 are reported here against the fall baseline. The assessment is the same screener the district has used since 2023.",
      "Across K-2, 64 percent of students are at or above the benchmark, up from 57 percent in the fall. The largest gain is in first grade. Kindergarten remains the grade with the widest spread.",
      "Intervention groups for the fourth quarter are scheduled in 30-minute blocks during the literacy block. Additional tutor hours funded by the early-literacy grant begin the week of April 13.",
      "Building principals will review class-level results with teachers at the April 21 institute day. No curriculum adoption is requested at this meeting.",
    ],
  },
  "demo-att-personnel": {
    title: "Personnel — Recommended Employment",
    subtitle: "Closed session — appointment of specific employees",
    boardOnly: true,
    paragraphs: [
      "The Board may consider these recommendations in closed session. This document names the candidates and is not part of the public agenda.",
      "Recommendation 1. Certified staff, Maple Street Elementary, grade 3. The candidate holds a Professional Educator License with an elementary endorsement and has three years of experience in a neighboring district. Proposed placement on the BA+15 lane, step 4.",
      "Recommendation 2. Certified staff, Riverbend High School, mathematics. The candidate holds a Professional Educator License with a senior-high mathematics endorsement. Proposed placement on the MA lane, step 6.",
      "Background checks and licensure verification are complete for both candidates. The Superintendent recommends appointment effective the start of the 2026-2027 school year, contingent on Board approval.",
    ],
  },
};

const cache = new Map<string, Uint8Array>();

/** One-page PDF for a seeded attachment, or null if the id is not a demo file. */
export function getDemoAttachmentPdf(id: string): Uint8Array | null {
  const doc = DEMO_DOCUMENTS[id];
  if (!doc) return null;
  const cached = cache.get(id);
  if (cached) return cached;
  const pdf = buildPdf(doc);
  cache.set(id, pdf);
  return pdf;
}

export function demoAttachmentFileSize(id: string): number {
  return getDemoAttachmentPdf(id)?.byteLength ?? 0;
}

function buildPdf(doc: DemoDocument): Uint8Array {
  const lines: { text: string; size: number; gap: number }[] = [];
  lines.push({ text: "Riverbend Community School District", size: 11, gap: 16 });
  if (doc.boardOnly) {
    lines.push({ text: "BOARD ONLY - not published with the public agenda", size: 10, gap: 18 });
  }
  lines.push({ text: ascii(doc.title), size: 16, gap: 14 });
  lines.push({ text: ascii(doc.subtitle), size: 10, gap: 22 });
  for (const paragraph of doc.paragraphs) {
    const wrapped = wrap(ascii(paragraph), 86);
    wrapped.forEach((text, i) => {
      lines.push({ text, size: 11, gap: i === wrapped.length - 1 ? 16 : 14 });
    });
  }

  const ops: string[] = ["BT", "/F1 11 Tf", "72 720 Td"];
  for (const line of lines) {
    ops.push(`/F1 ${line.size} Tf`);
    ops.push(`(${pdfEscape(line.text)}) Tj`);
    ops.push(`0 -${line.gap} Td`);
  }
  ops.push("ET");
  // Keep the stream ASCII so string length equals byte length.
  const stream = ops.join("\n");

  const objects = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj\n",
    `4 0 obj << /Length ${stream.length} >> stream\n${stream}\nendstream\nendobj\n`,
    "5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
  ];

  let body = "%PDF-1.1\n";
  const offsets = [0];
  for (const obj of objects) {
    offsets.push(body.length);
    body += obj;
  }
  const xrefAt = body.length;
  let xref = `xref\n0 6\n0000000000 65535 f \n`;
  for (let i = 1; i <= 5; i++) {
    xref += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  }
  body += xref;
  body += `trailer << /Size 6 /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return new TextEncoder().encode(body);
}

function ascii(value: string): string {
  return value.replace(/[^\x20-\x7E]/g, " ");
}

function pdfEscape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function wrap(text: string, width: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (next.length > width && current) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  if (current) lines.push(current);
  return lines;
}
