import { NextResponse } from "next/server";
import { requireAuth } from "@/lib/api-auth";
import { refuseDriveGrantWhileImpersonating } from "@/lib/google/impersonation-guard";
import { getValidAccessToken } from "@/lib/google/token";
import { userDriveAccountUsable } from "@/lib/google/user-drive-token";
import { DRIVE_ACCESS_REQUIRED } from "@/lib/google/drive-access";

// GET /api/drive/picker-token
// Returns a valid Google OAuth access token for the Drive Picker
export async function GET() {
  const result = await requireAuth();
  if ("response" in result) return result.response;

  // The token is the signed-in person's own; an impersonator must not receive
  // the person they are acting as.
  const refused = await refuseDriveGrantWhileImpersonating();
  if (refused) return refused;

  // No Google account, or one that signed in without granting Drive (sign-in
  // no longer asks — see src/lib/google/drive-access.ts). The client answers
  // this code by offering the connect step rather than an error.
  if (!(await userDriveAccountUsable(result.user.id))) {
    return NextResponse.json(
      { error: "Connect Google Drive to choose a file from it.", code: DRIVE_ACCESS_REQUIRED },
      { status: 403 }
    );
  }

  try {
    const accessToken = await getValidAccessToken(result.user.id);
    return NextResponse.json({ data: { accessToken } });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Failed to get access token",
      },
      { status: 401 }
    );
  }
}
