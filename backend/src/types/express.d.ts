import type { AuthenticatedUser } from "../auth/interfaces/authenticated-user.interface";

declare global {
  namespace Express {
    interface Request {
      id: string;
      // AUTH plan section 15: attached by AuthGuard after JWT/API-key
      // verification. Absent on @Public() routes and before the guard runs.
      user?: AuthenticatedUser;
    }
  }
}

export {};
