"use client";

import { createContext, useContext, ReactNode } from "react";
import { Role } from "./types";
import type { Plan } from "./tenant";
// Type-only: erased at compile time, so no server module reaches the client bundle.
import type { PlatformSwitchMethod } from "./platform-switch";
import { DEFAULT_TIME_ZONE, resolveTimeZone } from "./time-zones";

interface RoleContextType {
  role: Role;
  plan: Plan;
  isProEnabled: boolean;
  isMultiTenant: boolean;
  user: {
    id: string;
    name: string;
    email: string;
    image?: string | null;
    role: Role;
    /** An admin set this person's password; they must choose their own. */
    mustChangePassword?: boolean;
  } | null;
  districtName: string | null;
  /** The district's IANA time zone; Central until one is chosen in Settings. */
  timeZone: string;
  /** Hours the public waits after publish-time visibility opens; 0 = immediate. */
  publicViewDelayHours: number;
  brandLogo: string | null;
  brandDark: string | null;
  tenantSlug: string | null;
  /**
   * The district's `libraryEnabled` capability, already resolved against plan
   * and the master AI switch in the root layout. Lets the nav and the Library
   * page agree with the API without each refetching `/api/config/public`.
   */
  isLibraryEnabled: boolean;
  /**
   * Set only when this session's email IS `PLATFORM_ADMIN_EMAIL` but the
   * session itself is an ordinary district one — the sidebar then offers a
   * re-authentication into /platform. Never a grant; see
   * `src/lib/platform-switch.ts`.
   */
  platformSwitch: PlatformSwitchMethod | null;
}

const RoleContext = createContext<RoleContextType>({
  role: "PUBLIC",
  plan: "DEFAULT",
  isProEnabled: false,
  isMultiTenant: false,
  user: null,
  districtName: null,
  timeZone: DEFAULT_TIME_ZONE,
  publicViewDelayHours: 0,
  brandLogo: null,
  brandDark: null,
  tenantSlug: null,
  isLibraryEnabled: false,
  platformSwitch: null,
});

interface RoleProviderProps {
  children: ReactNode;
  plan?: Plan;
  isProEnabled?: boolean;
  isMultiTenant?: boolean;
  user?: {
    id: string;
    name: string;
    email: string;
    image?: string | null;
    role: Role;
  } | null;
  districtName?: string | null;
  timeZone?: string | null;
  publicViewDelayHours?: number;
  brandLogo?: string | null;
  brandDark?: string | null;
  tenantSlug?: string | null;
  isLibraryEnabled?: boolean;
  platformSwitch?: PlatformSwitchMethod | null;
}

export function RoleProvider({ children, user, plan, isProEnabled, isMultiTenant, districtName, timeZone, publicViewDelayHours, brandLogo, brandDark, tenantSlug, isLibraryEnabled, platformSwitch }: RoleProviderProps) {
  const role: Role = user?.role ?? "PUBLIC";
  return (
    <RoleContext.Provider value={{ role, plan: plan ?? "DEFAULT", isProEnabled: isProEnabled ?? false, isMultiTenant: isMultiTenant ?? false, user: user ?? null, districtName: districtName ?? null, timeZone: resolveTimeZone(timeZone), publicViewDelayHours: publicViewDelayHours ?? 0, brandLogo: brandLogo ?? null, brandDark: brandDark ?? null, tenantSlug: tenantSlug ?? null, isLibraryEnabled: isLibraryEnabled ?? false, platformSwitch: platformSwitch ?? null }}>
      {children}
    </RoleContext.Provider>
  );
}

export function useRole() {
  return useContext(RoleContext);
}
