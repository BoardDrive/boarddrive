"use client";

import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { startDriveConnect } from "@/lib/google/drive-access";

/**
 * The explanation shown before sending someone to Google to grant Drive
 * access — asked for on first use rather than at sign-in
 * (src/lib/google/drive-access.ts). Shared by every "choose from Google
 * Drive" picker, so the wording of what BoardDrive can see stays one promise.
 */
export default function ConnectDriveDialog({
  open,
  onOpenChange,
  prefix,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `/${tenantSlug}` or "" — where the connect route lives. */
  prefix: string;
}) {
  // The hop to Google is a full page load that the top progress bar does not
  // see, so the button carries the feedback until the browser leaves.
  const [connecting, setConnecting] = useState(false);

  // Coming back with the Back button restores this page from the bfcache with
  // the dialog still open and the flag still set.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => {
      if (e.persisted) setConnecting(false);
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setConnecting(false);
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-w-md p-6 flex flex-col gap-4">
        <DialogHeader>
          <DialogTitle>Connect Google Drive</DialogTitle>
          <DialogDescription>
            Picking a file reads it from your own Google Drive, so Google needs to
            confirm BoardDrive may open the files you choose.
          </DialogDescription>
        </DialogHeader>
        <p className="text-sm text-muted-foreground">
          BoardDrive only sees files you pick — not the rest of your Drive.
          You&apos;ll come straight back here, or you can upload the file from
          your computer instead.
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            loading={connecting}
            onClick={() => {
              if (connecting) return;
              setConnecting(true);
              startDriveConnect(prefix);
            }}
          >
            Continue with Google
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
