import { create } from "zustand";
import type { User } from "../types/api";

interface AuthState {
  user: User | null;
  accessToken: string | null;
  initialized: boolean;
  /** Preserves a queue chosen before login/register so first-time users land right back in booking. */
  pendingQueueId: string | null;
  setSession: (user: User, accessToken: string) => void;
  setUser: (user: User) => void;
  clearSession: () => void;
  setInitialized: () => void;
  setPendingQueueId: (id: string | null) => void;
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  accessToken: null,
  initialized: false,
  pendingQueueId: null,
  setSession: (user, accessToken) => set({ user, accessToken, initialized: true }),
  setUser: (user) => set({ user }),
  clearSession: () => set({ user: null, accessToken: null, initialized: true }),
  setInitialized: () => set({ initialized: true }),
  setPendingQueueId: (pendingQueueId) => set({ pendingQueueId }),
}));
