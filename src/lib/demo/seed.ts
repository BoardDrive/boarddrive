import type { Meeting, Section, AgendaItem, Attachment } from "@/lib/types";
import { renumberTitles } from "@/lib/agenda-titles";
import { DEMO_MEETING_ID, DEMO_PAST_MEETING_ID } from "./constants";
import { demoAvatarUrl } from "./avatars";
import { demoAttachmentFileSize } from "./documents";

/**
 * The agenda a visitor lands on.
 *
 * Written to look like a real regular meeting — a consent agenda with several
 * items, a private personnel section, an action item with a recommended
 * motion, public and board-only files with AI descriptions and summaries —
 * because the point of the demo is that a board secretary recognises their
 * own agenda in it. It is fiction: a made-up district, made-up names,
 * made-up dollar amounts.
 */

/** The seeded meeting sits a couple of weeks out, whenever the demo is opened. */
function upcomingDate(daysAhead: number): string {
  const d = new Date();
  d.setDate(d.getDate() + daysAhead);
  return d.toISOString().slice(0, 10);
}

let itemCounter = 0;

function item(
  sectionId: string,
  partial: Partial<AgendaItem> & { title: string },
): AgendaItem {
  itemCounter += 1;
  return {
    id: `demo-item-${itemCounter}`,
    sectionId,
    title: partial.title,
    description: partial.description ?? "",
    recommendedAction: partial.recommendedAction ?? "",
    recommendedActionType: partial.recommendedActionType ?? "MOTION",
    sortOrder: partial.sortOrder ?? itemCounter,
    status: partial.status ?? "READY_TO_PUBLISH",
    isPrivate: partial.isPrivate ?? false,
    createdBy: "demo-user",
    attachments: partial.attachments ?? [],
    aiSummary: partial.aiSummary ?? null,
    aiSummaryAt: partial.aiSummaryAt ?? null,
  };
}

const DEMO_FILE_STAMP = "2026-04-02T15:10:00.000Z";

/**
 * A seeded PDF. `storageKey` is a marker, not a real blob: it makes
 * `hasStoredBytes` true so the editor's preview tile is clickable, and the
 * shim serves the bytes from `documents.ts` when the viewer asks.
 */
function file(
  itemId: string,
  id: string,
  partial: {
    fileName: string;
    description: string;
    aiSummary: string;
    isPrivate?: boolean;
    sortOrder: number;
  },
): Attachment {
  return {
    id,
    agendaItemId: itemId,
    fileName: partial.fileName,
    description: partial.description,
    driveFileId: null,
    storageKey: `demo/${id}.pdf`,
    storageProvider: "vercel_blob",
    mimeType: "application/pdf",
    fileSize: demoAttachmentFileSize(id),
    sortOrder: partial.sortOrder,
    isPrivate: partial.isPrivate ?? false,
    htmlContent: null,
    aiSummary: partial.aiSummary,
    aiSummaryAt: DEMO_FILE_STAMP,
    createdAt: DEMO_FILE_STAMP,
    updatedAt: DEMO_FILE_STAMP,
  };
}

function section(
  meetingId: string,
  id: string,
  sortOrder: number,
  partial: Partial<Section> & { title: string },
): Section {
  return {
    id,
    meetingId,
    title: partial.title,
    description: partial.description ?? null,
    motion: partial.motion ?? null,
    motionIsReady: partial.motionIsReady ?? false,
    descriptionIsPrivate: false,
    descriptionIsReady: false,
    sortOrder,
    isPrivate: partial.isPrivate ?? false,
    motionSortOrder: 0,
    items: partial.items ?? [],
  };
}

function buildUpcomingMeeting(): Meeting {
  const id = DEMO_MEETING_ID;

  const callToOrder = section(id, "demo-section-call-to-order", 1, {
    title: "Call to Order and Roll Call",
    description:
      "<p>The President calls the meeting to order and the Secretary calls the roll.</p>",
    items: [],
  });
  callToOrder.items = [
    item(callToOrder.id, {
      title: "Roll Call",
      description: "<p>Secretary calls the roll of the Board of Education.</p>",
      recommendedAction: "Roll call vote",
      recommendedActionType: "ROLL_CALL",
      sortOrder: 1,
    }),
    item(callToOrder.id, {
      title: "Pledge of Allegiance",
      description: "",
      recommendedAction: "",
      recommendedActionType: "STATEMENT",
      sortOrder: 2,
    }),
  ];

  const recognition = section(id, "demo-section-recognition", 2, {
    title: "Recognition and Public Comment",
    description:
      "<p>Members of the public wishing to address the Board are asked to sign in before the meeting begins. Comments are limited to three minutes.</p>",
    items: [],
  });
  recognition.items = [
    item(recognition.id, {
      title: "Recognition of the Riverbend High School Robotics Team",
      description:
        "<p>The team placed second at the regional competition in March and advances to the state finals. Coach Alvarez and four team captains will be present.</p>",
      recommendedAction: "",
      recommendedActionType: "STATEMENT",
      sortOrder: 1,
    }),
    item(recognition.id, {
      title: "Public Comment",
      description:
        "<p>Time reserved for comment from members of the public on matters within the Board's jurisdiction.</p>",
      recommendedAction: "",
      recommendedActionType: "STATEMENT",
      sortOrder: 2,
    }),
  ];

  const consent = section(id, "demo-section-consent", 3, {
    title: "Consent Agenda",
    description:
      "<p>All items under the consent agenda are considered routine and are enacted by a single motion. Any member may ask that an item be removed for separate discussion.</p>",
    motion:
      "I move that the Board approve the consent agenda as presented.",
    motionIsReady: true,
    items: [],
  });
  const minutesItem = item(consent.id, {
    title: "Approval of Minutes — Regular Meeting",
    description:
      "<p>Minutes of the regular meeting held the previous month, as prepared by the Secretary.</p>",
    recommendedAction: "Approve as presented",
    sortOrder: 1,
  });
  minutesItem.attachments = [
    file(minutesItem.id, "demo-att-minutes", {
      fileName: "Minutes — Regular Meeting.pdf",
      description:
        "Minutes of the previous regular meeting, including roll call, consent items, and adjournment at 8:42 p.m.",
      aiSummary:
        "The Board approved last month's minutes and the Treasurer's report, heard an enrollment update, and adjourned at 8:42 p.m. Member Chen was absent; all recorded votes were 4-0.",
      sortOrder: 1,
    }),
  ];

  const financialItem = item(consent.id, {
    title: "Monthly Financial Report and Bills Payable",
    description:
      "<p>Treasurer's report for the month, together with the schedule of bills payable in the amount of $1,284,900.13.</p>",
    recommendedAction: "Approve the financial report and authorize payment",
    sortOrder: 2,
  });
  financialItem.attachments = [
    file(financialItem.id, "demo-att-treasurer", {
      fileName: "Treasurer's Report — March 2026.pdf",
      description:
        "Monthly receipts, disbursements, and fund balances, with bills payable totaling $1,284,900.13.",
      aiSummary:
        "Education Fund ended the month at $4.81 million. Operations and Maintenance ended at $1.10 million. The Treasurer recommends paying $1,284,900.13 in bills, the largest of which are utilities, transportation, and food service.",
      sortOrder: 1,
    }),
    file(financialItem.id, "demo-att-invoices", {
      fileName: "Vendor Invoice Register — March 2026.pdf",
      description:
        "Line-by-line invoice register, including vendor identifiers and account codes. Board only.",
      aiSummary:
        "This is the detailed register behind the public bills list. Several lines identify individual employees or pending personnel matters, which is why it is withheld from the public packet. The business office has matched each invoice to a purchase order.",
      isPrivate: true,
      sortOrder: 2,
    }),
  ];

  const fieldTripItem = item(consent.id, {
    title: "Field Trip Request — Grade 8 Science, Riverbend Nature Center",
    description:
      "<p>Two-day trip in May for approximately 140 eighth-grade students. Transportation by district bus; substitute coverage arranged.</p>",
    recommendedAction: "Approve as presented",
    sortOrder: 3,
  });
  fieldTripItem.attachments = [
    file(fieldTripItem.id, "demo-att-fieldtrip", {
      fileName: "Grade 8 Science Field Trip Request.pdf",
      description:
        "Two-day overnight at Riverbend Nature Center for about 140 eighth graders. Family cost $45, with foundation scholarships.",
      aiSummary:
        "The trip covers stream ecology and the local watershed unit. District buses, arranged substitutes, and overnight staffing (three certified staff and four parent chaperones) are in place. No student is excluded for inability to pay.",
      sortOrder: 1,
    }),
  ];

  consent.items = [
    minutesItem,
    financialItem,
    fieldTripItem,
    item(consent.id, {
      title: "Surplus Property — Retired Classroom Technology",
      description:
        "<p>Declare 63 laptops and 12 document cameras, all beyond their service life, as surplus property and authorize their disposal.</p>",
      recommendedAction: "Declare surplus and authorize disposal",
      sortOrder: 4,
    }),
  ];

  const action = section(id, "demo-section-action", 4, {
    title: "Action Items",
    items: [],
  });
  const calendarItem = item(action.id, {
    title: "Adoption of the 2026–2027 School Calendar",
    description:
      "<p>The calendar committee met four times between October and February and reviewed feedback from staff and families. The recommended calendar preserves a full week at Thanksgiving and moves institute days to the Monday following each grading period.</p>",
    recommendedAction:
      "I move that the Board adopt the 2026–2027 school calendar as presented.",
    sortOrder: 1,
    aiSummary:
      "<p>The committee's recommended calendar keeps a full Thanksgiving week, places institute days after each grading period, and matches last year's student and teacher day counts (176 / 180). First student day is August 19, 2026; last student day is June 4, with June 5 held as an emergency day.</p>",
    aiSummaryAt: DEMO_FILE_STAMP,
  });
  calendarItem.attachments = [
    file(calendarItem.id, "demo-att-calendar", {
      fileName: "2026-2027 School Calendar.pdf",
      description:
        "Committee-recommended calendar. First student day August 19, 2026; last student day June 4.",
      aiSummary:
        "The calendar preserves a full Thanksgiving week and puts institute days on the Monday after each grading period. Winter break runs December 21 to January 5. If adopted, it will be posted the next morning and filed with the regional office.",
      sortOrder: 1,
    }),
  ];

  const roofItem = item(action.id, {
    title: "Award of Bid — Roof Replacement, Maple Street Elementary",
    description:
      "<p>Three bids were received and opened publicly. The low responsible bid is from Kestrel Roofing at $846,500, which is within the amount budgeted in the capital plan. Work would begin the week after the last student day.</p>",
    recommendedAction:
      "I move that the Board award the roof replacement contract for Maple Street Elementary to Kestrel Roofing in the amount of $846,500.",
    sortOrder: 2,
    aiSummary:
      "<p>Kestrel Roofing is the low responsible bidder at $846,500, inside the $875,000 capital-plan budget. Reference checks on Kestrel were positive. The staff memorandum (board only) discusses a warranty claim involving the high bidder and recommends award to Kestrel.</p>",
    aiSummaryAt: DEMO_FILE_STAMP,
  });
  roofItem.attachments = [
    file(roofItem.id, "demo-att-bidtab", {
      fileName: "Bid Tabulation — Maple Street Roof.pdf",
      description:
        "Public bid opening results. Kestrel Roofing $846,500; Prairiehawk $911,200; Northline $1,048,750.",
      aiSummary:
        "Three bids were opened on April 2. Kestrel is the low responsible bidder at $846,500, within budget. Work would start after the last student day with substantial completion before August 1.",
      sortOrder: 1,
    }),
    file(roofItem.id, "demo-att-staff-roof", {
      fileName: "Staff Recommendation — Roof Award.pdf",
      description:
        "Confidential evaluation of bidders, including reference checks. Board only.",
      aiSummary:
        "Staff recommend Kestrel. Prairiehawk had a coordination delay on the gym roof. Northline, the high bidder, has a pending warranty claim in an adjacent district that counsel says is not disqualifying but is a reason not to skip the lower responsible bid.",
      isPrivate: true,
      sortOrder: 2,
    }),
  ];

  action.items = [
    calendarItem,
    roofItem,
    item(action.id, {
      title: "First Reading — Board Policy 4:60, Purchases and Contracts",
      description:
        "<p>Housekeeping revisions bringing the policy current with statutory bid thresholds. No action is requested at first reading.</p>",
      recommendedAction: "",
      recommendedActionType: "STATEMENT",
      status: "DRAFT",
      sortOrder: 3,
    }),
  ];

  const reports = section(id, "demo-section-reports", 5, {
    title: "Reports",
    items: [],
  });
  const literacyItem = item(reports.id, {
    title: "Curriculum and Instruction — Early Literacy Update",
    description:
      "<p>Mid-year benchmark results for grades K–2 and the intervention schedule for the fourth quarter.</p>",
    recommendedAction: "",
    recommendedActionType: "STATEMENT",
    status: "DRAFT",
    sortOrder: 2,
  });
  literacyItem.attachments = [
    file(literacyItem.id, "demo-att-literacy", {
      fileName: "K-2 Early Literacy Mid-Year Benchmark.pdf",
      description:
        "Mid-year screener results versus the fall baseline, plus the fourth-quarter intervention schedule.",
      aiSummary:
        "64 percent of K-2 students are at or above benchmark, up from 57 percent in the fall. First grade gained the most; kindergarten still has the widest spread. Fourth-quarter intervention groups start April 13 using early-literacy grant tutor hours.",
      sortOrder: 1,
    }),
  ];
  reports.items = [
    item(reports.id, {
      title: "Superintendent's Report",
      description:
        "<p>Enrollment update, spring assessment window, and an early look at summer facilities work.</p>",
      recommendedAction: "",
      recommendedActionType: "STATEMENT",
      sortOrder: 1,
    }),
    literacyItem,
  ];

  // The private section demonstrates the thing districts ask about first:
  // closed-session material that never appears on the public agenda.
  const closed = section(id, "demo-section-closed", 6, {
    title: "Closed Session",
    description:
      "<p>The Board may enter closed session to consider the appointment, employment, compensation, discipline, performance, or dismissal of specific employees.</p>",
    isPrivate: true,
    motion:
      "I move that the Board enter closed session at ____ p.m. for the purposes stated.",
    motionIsReady: true,
    items: [],
  });
  const personnelItem = item(closed.id, {
    title: "Personnel — Recommended Employment",
    description:
      "<p>Two certified staff recommendations for the coming school year.</p>",
    recommendedAction: "Discussion in closed session",
    isPrivate: true,
    sortOrder: 1,
  });
  personnelItem.attachments = [
    file(personnelItem.id, "demo-att-personnel", {
      fileName: "Personnel Recommendations — Confidential.pdf",
      description:
        "Two certified staff recommendations for 2026-2027, with proposed lanes and steps. Closed session.",
      aiSummary:
        "Two appointments are recommended, both contingent on Board approval: a grade 3 teacher at Maple Street (BA+15, step 4) and a high school mathematics teacher (MA, step 6). Background checks and licensure verification are complete.",
      isPrivate: true,
      sortOrder: 1,
    }),
  ];
  closed.items = [personnelItem];

  const adjourn = section(id, "demo-section-adjourn", 7, {
    title: "Adjournment",
    motion: "I move that the meeting be adjourned.",
    motionIsReady: true,
    items: [],
  });

  return {
    id,
    title: "Regular Board Meeting",
    type: "REGULAR",
    date: upcomingDate(16),
    time: "7:00 PM",
    location: "Riverbend High School — Board Room",
    status: "DRAFT",
    // Same "1. Section" / "A. Item" prefixes the real apply-template path
    // writes — without them the editor shows bare titles until a drag
    // reletters, which looks broken on first open.
    sections: renumberTitles([
      callToOrder,
      recognition,
      consent,
      action,
      reports,
      closed,
      adjourn,
    ]),
    aiSummaryVisibleToBoard: false,
    podcastAudioDriveId: null,
    podcastAudioVisibleToBoard: false,
    phoneBriefingVisibleToBoard: true,
  };
}

/**
 * A second, already-published meeting. It exists so "Clone from a previous
 * meeting" and "Move item to another meeting" have a real target — two
 * features that look broken against an empty list.
 */
function buildPastMeeting(): Meeting {
  const id = DEMO_PAST_MEETING_ID;
  const consent = section(id, "demo-past-section-consent", 1, {
    title: "Consent Agenda",
    motion: "I move that the Board approve the consent agenda as presented.",
    motionIsReady: true,
    items: [],
  });
  consent.items = [
    item(consent.id, {
      title: "Approval of Minutes — Regular Meeting",
      description: "<p>Minutes as prepared by the Secretary.</p>",
      recommendedAction: "Approve as presented",
      sortOrder: 1,
    }),
    item(consent.id, {
      title: "Monthly Financial Report and Bills Payable",
      description: "<p>Treasurer's report and schedule of bills payable.</p>",
      recommendedAction: "Approve the financial report and authorize payment",
      sortOrder: 2,
    }),
  ];

  return {
    id,
    title: "Regular Board Meeting",
    type: "REGULAR",
    date: upcomingDate(-14),
    time: "7:00 PM",
    location: "Riverbend High School — Board Room",
    status: "PUBLISHED",
    sections: renumberTitles([consent]),
    aiSummaryVisibleToBoard: false,
    podcastAudioDriveId: null,
    podcastAudioVisibleToBoard: false,
    phoneBriefingVisibleToBoard: true,
  };
}

/** A fresh, unmodified copy of the demo agenda. Called on first open and Reset. */
export function buildDemoMeetings(): Meeting[] {
  itemCounter = 0;
  return [buildUpcomingMeeting(), buildPastMeeting()];
}

/**
 * Board members the "responsible party" pickers offer. Served in place of
 * /api/tenant/members, which in the real app reads the tenant's users table.
 */
export const DEMO_MEMBERS = [
  {
    id: "demo-user",
    name: "Dana Whitfield",
    email: "secretary@riverbend.example",
    role: "SUPERUSER",
    image: demoAvatarUrl("demo-user"),
  },
  {
    id: "demo-user-2",
    name: "Marcus Ellery",
    email: "superintendent@riverbend.example",
    role: "ADMIN",
    image: demoAvatarUrl("demo-user-2"),
  },
  {
    id: "demo-user-3",
    name: "Priya Raman",
    email: "business@riverbend.example",
    role: "STAFF",
    image: demoAvatarUrl("demo-user-3"),
  },
  {
    id: "demo-user-4",
    name: "Tom Okafor",
    email: "president@riverbend.example",
    role: "BOARD_PRESIDENT",
    image: demoAvatarUrl("demo-user-4"),
  },
] as const;

/** The signed-in identity the demo presents. Never authenticated anywhere. */
export { DEMO_USER } from "./user";
