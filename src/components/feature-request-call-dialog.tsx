"use client";

import { PhoneCallDialog } from "@/components/phone-briefing-dialog";

/**
 * "Request a feature by phone" — a superuser asks for a short call in which
 * an AI assistant asks about the feature they want, then emails the summary
 * to the BoardDrive team with a copy to them. See src/ee/voice/feature-request.ts.
 */
export default function FeatureRequestCallDialog({
  prefix,
  onClose,
}: {
  prefix: string;
  onClose: () => void;
}) {
  return (
    <PhoneCallDialog
      url={`${prefix}/api/feature-request-call`}
      onClose={onClose}
      title="Request a feature by phone"
      description="An AI assistant will call and ask a few questions about the feature you'd like. At the end it reads back a summary, and once you confirm, emails it to the BoardDrive team with a copy to you. The call is not recorded."
      durationNote="Calls take about five minutes and last at most ten."
    />
  );
}
