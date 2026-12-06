import { type Role } from "./types";

export interface ImpersonatorInfo {
  id: string;
  name: string;
  email: string;
  returnPath: string;
}

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      name: string;
      email: string;
      image?: string | null;
      role: Role;
      mustChangePassword: boolean;
      /** When this session began (ms); null for a token from before it was recorded. */
      signedInAt?: number | null;
      tenantId?: string;
      tenantSlug?: string | null;
      impersonator?: ImpersonatorInfo;
    };
  }
}

